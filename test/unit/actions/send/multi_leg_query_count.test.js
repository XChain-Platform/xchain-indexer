'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const crypto = require('crypto');
const sinon = require('sinon');

const { createMockIndexer, createBaseData, createTokenInfo } = require('../../../fixtures/mocks.js');
const { getLogger } = require('../../../../src/observability/index.js');
const Database = require('../../../../src/db/index.js');
const Send = require('../../../../src/actions/send/index.js');
const fixture = require('../../../fixtures/send/multi_leg_ledger_rows.json');

const SOURCE = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58(buffer){
    let value = BigInt('0x' + buffer.toString('hex'));
    let encoded = '';
    while(value > 0n){
        encoded = ALPHABET[Number(value % 58n)] + encoded;
        value /= 58n;
    }
    for(const byte of buffer){
        if(byte !== 0) break;
        encoded = '1' + encoded;
    }
    return encoded;
}

function destination(index){
    let payload = Buffer.alloc(21);
    payload[0] = 0x6f;
    payload.writeUInt32BE(index + 1, 17);
    let first = crypto.createHash('sha256').update(payload).digest();
    let checksum = crypto.createHash('sha256').update(first).digest().subarray(0, 4);
    return base58(Buffer.concat([payload, checksum]));
}

function actions(indexer, runControllerGuard){
    return {
        config: indexer.config,
        util: indexer.util,
        mapper: indexer.mapper,
        decoderDb: indexer.decoderDb,
        indexerDb: indexer.indexerDb,
        protocolChanges: {
            isDefined: sinon.stub().returns(true),
            isEnabled: sinon.stub().resolves(true)
        },
        actionExecute: { runControllerGuard },
        processAction: sinon.stub().resolves()
    };
}

function paramsFor(count, options = {}){
    let params = ['1', 'TEST'];
    for(let i = 0; i < count; i++)
        params.push(options.amount || '1', destination(options.repeatDestination ? 0 : i));
    params.push('');
    return params;
}

function sortedBalances(rows){
    return rows.sort((a, b) => a.address.localeCompare(b.address) || a.tick.localeCompare(b.tick));
}

function assertStatementCount(result, prefix, count){
    assert.strictEqual(result.statements.filter((sql) => sql.startsWith(prefix)).length, count);
}

function assertBulkStatementShape(result, count){
    const chunks = Math.ceil(count / 500);
    assertStatementCount(result, 'SELECT id, address FROM index_addresses WHERE id IN',
        Math.ceil((count + 1) / 500));
    assertStatementCount(result, 'SELECT id, tick FROM index_tickers WHERE id IN', 1);
    assertStatementCount(result, 'INSERT INTO sends', chunks);
    assertStatementCount(result, 'INSERT INTO credits', chunks);
    assertStatementCount(result, 'INSERT INTO debits', 1);
}

async function runSend(count, options = {}){
    let indexer = createMockIndexer();
    indexer.config['GAS_SCHEDULE'] = { VM_GUARD_GAS_CEILING: 1000 };
    indexer.config['GAS_PRICE'] = '0.00000001';
    let db = indexer.indexerDb;
    db.config = indexer.config;
    let runControllerGuard = sinon.stub().resolves({
        allow: true, reason: null, gasBilled: 0, payoutLegs: null
    });
    let handler = new Send(actions(indexer, runControllerGuard));
    let token = createTokenInfo({ TICK: 'TEST', TICK_ID: 1, DECIMALS: 0 });
    let gas = createTokenInfo({ TICK: indexer.config['GAS'], TICK_ID: 2, DECIMALS: 8 });
    let addresses = [SOURCE, ...Array.from(
        { length: count }, (_, i) => destination(options.repeatDestination ? 0 : i))];
    let addressIds = new Map(addresses.map((address, i) => [address, i + 1]));
    let addressNames = new Map([...addressIds].map(([address, id]) => [id, address]));
    let statusNames = new Map();
    let tables = {
        sends: [],
        credits: [],
        debits: [],
        balances: new Map([[addressIds.get(SOURCE) + '\0' + token.TICK_ID, String(count + 10)]])
    };

    db._sendBulkStatements = true;
    db.transactionConnection = {};
    db.blockIndex = 100;
    db.suppressIndexIdCreation = false;
    db.probeRecoveryPending = sinon.stub().resolves(false);
    db._smtTouched = new Set();
    db.smtAddressName = Database.prototype.smtAddressName.bind(db);
    db.smtTickName = Database.prototype.smtTickName.bind(db);
    db.smtTouchNames = Database.prototype.smtTouchNames.bind(db);

    db.doQuery.callsFake(async (sql, args = []) => {
        sql = String(sql);
        if(sql.startsWith('SELECT id, address FROM index_addresses WHERE id IN'))
            return args.map((id) => ({ id, address: addressNames.get(Number(id)) }));
        if(sql.startsWith('SELECT id, tick FROM index_tickers WHERE id IN'))
            return args.map((id) => ({ id, tick: Number(id) === token.TICK_ID ? token.TICK : gas.TICK }));
        if(sql.startsWith('SELECT id, address FROM index_addresses'))
            return args.map((address) => ({ id: addressIds.get(address), address }));
        if(sql.startsWith('SELECT address FROM index_addresses WHERE id='))
            return [{ address: addressNames.get(args[0]) }];
        if(sql.startsWith('SELECT tick FROM index_tickers WHERE id='))
            return [{ tick: Number(args[0]) === token.TICK_ID ? token.TICK : gas.TICK }];
        if(sql.includes('FROM addresses a1')) return [];
        if(sql.includes('FROM token_controllers')){
            if(!options.controllers) return [];
            return [{
                subject_id: token.TICK_ID, action_class: 'transfer', action_index: 1,
                contract_index: 700, is_unbind: 0, cooldown_end_block: null
            }];
        }
        if(sql.includes('FROM address_controllers')){
            if(!options.controllers) return [];
            return [...addressIds.values()].map((addressId) => ({
                subject_id: addressId, action_class: 'transfer', action_index: 2,
                contract_index: 701, is_unbind: 0, cooldown_end_block: null
            }));
        }
        if(sql.startsWith('SELECT action_index FROM sends')) return [];
        if(sql.startsWith('INSERT INTO sends')){
            for(let i = 0; i < args.length; i += 7){
                tables.sends.push({
                    action_index: args[i + 5],
                    tick: 'TEST',
                    amount: String(args[i + 2]),
                    destination: addressNames.get(args[i + 1]),
                    memo: '',
                    status: statusNames.get(args[i + 4]),
                    ordinal: args[i + 6]
                });
            }
            return [];
        }
        if(sql.startsWith('SELECT action_index FROM credits')) return [];
        if(sql.startsWith('SELECT action_index FROM debits')) return [];
        if(sql.startsWith('INSERT INTO credits')){
            for(let i = 0; i < args.length; i += 4){
                tables.credits.push({
                    action_index: args[i + 1], tick: 'TEST', amount: String(args[i]),
                    address: addressNames.get(args[i + 2])
                });
            }
            return [];
        }
        if(sql.startsWith('INSERT INTO debits')){
            for(let i = 0; i < args.length; i += 4){
                tables.debits.push({
                    action_index: args[i + 1], tick: 'TEST', amount: String(args[i]),
                    address: addressNames.get(args[i + 2])
                });
            }
            return [];
        }
        if(sql.startsWith('SELECT address_id, tick_id, amount FROM balances')){
            let rows = [];
            for(let i = 0; i < args.length; i += 2){
                let key = args[i] + '\0' + args[i + 1];
                if(tables.balances.has(key))
                    rows.push({ address_id: args[i], tick_id: args[i + 1], amount: tables.balances.get(key) });
            }
            return rows;
        }
        if(sql.startsWith('INSERT INTO balances')){
            for(let i = 0; i < args.length; i += 3)
                tables.balances.set(args[i + 1] + '\0' + args[i], String(args[i + 2]));
            return [];
        }
        if(sql.startsWith('DELETE FROM balances')){
            for(let i = 0; i < args.length; i += 2)
                tables.balances.delete(args[i] + '\0' + args[i + 1]);
            return [];
        }
        if(sql.startsWith('SELECT id FROM mappings_actions')) return [];
        return [];
    });

    db.getTokenInfo.callsFake(async (tick) => {
        await db.doQuery('SELECT token info for SEND', [tick]);
        return String(tick) === String(indexer.config['GAS']) ? gas : token;
    });
    db.getGatedPackThresholds.callsFake(async (tick) => {
        await db.doQuery('SELECT gated packs for SEND', [tick]);
        return [];
    });
    db.getAddressPreferences.callsFake(async (address) => {
        await db.doQuery('SELECT one address preference for SEND', [address]);
        return { FEE_PREFERENCE: 2, REQUIRE_MEMO: 0, DISPENSER_PREFERENCE: 1 };
    });
    db.getAddressBalances.callsFake(async (address) => {
        await db.doQuery('SELECT one address balance for SEND', [address]);
        return address === SOURCE ? { 1: String(count + 10), 2: '1000000' } : {};
    });
    db.isActionAllowed.callsFake(async (...args) => {
        await db.doQuery('SELECT one action policy for SEND', args);
        return true;
    });
    db.getTickerId.callsFake(async (tick) => {
        await db.doQuery('SELECT one ticker id for controller guard', [tick]);
        return String(tick) === String(indexer.config['GAS']) ? gas.TICK_ID : token.TICK_ID;
    });
    db.getAddressId.callsFake(async (address) => {
        await db.doQuery('SELECT one address id for controller guard', [address]);
        return addressIds.get(address);
    });
    db.getEffectiveTokenControllerForGuard.callsFake(async (...args) => {
        await db.doQuery('SELECT one token controller policy', args);
        return options.controllers ? { contract_index: 700 } : null;
    });
    db.getEffectiveAddressControllerForGuard.callsFake(async (...args) => {
        await db.doQuery('SELECT one address controller policy', args);
        return options.controllers ? { contract_index: 701 } : null;
    });
    db.createStatus.callsFake(async (status) => {
        await db.doQuery('SELECT status id for SEND', [status]);
        statusNames.set(1, status);
        return 1;
    });
    db.updateTokens.callsFake(async (ticks) => {
        await db.doQuery('UPDATE token supplies for SEND', ticks);
    });
    db.findDispenserSends.callsFake(async (actionIndex) => {
        await db.doQuery('SELECT dispenser sends for SEND', [actionIndex]);
        return [];
    });

    let data = createBaseData({
        ACTION: 'SEND', FORMAT: 1, SOURCE, BLOCK_INDEX: 100,
        ACTION_INDEX: 4000 + count
    });
    await handler.parse(paramsFor(count, options), data, null);

    tables.sends.sort((a, b) => a.ordinal - b.ordinal);
    for(const row of tables.sends) delete row.ordinal;
    let balances = sortedBalances([...tables.balances.entries()].map(([key, amount]) => {
        let [addressId, tickId] = key.split('\0');
        return {
            address: addressNames.get(Number(addressId)),
            tick: Number(tickId) === token.TICK_ID ? 'TEST' : indexer.config['GAS'],
            amount
        };
    }));
    let ledger = tables.debits.map((row) => ({ table: 'debits', ...row }))
        .concat(tables.credits.map((row) => ({ table: 'credits', ...row })));
    return {
        statementCount: db.doQuery.callCount,
        statements: db.doQuery.getCalls().map((call) => String(call.args[0])),
        rows: {
            sends: tables.sends,
            credits: tables.credits,
            debits: tables.debits,
            ledger,
            balances
        },
        status: data.STATUS,
        guardCalls: runControllerGuard.callCount
    };
}

describe('SEND multi-leg statement bound @regression @tier1', function () {
    beforeEach(function () {
        sinon.stub(getLogger(), 'info');
    });

    afterEach(function () {
        sinon.restore();
    });

    it('bounds statement growth by fixed-size chunks and preserves base rows', async function () {
        assert.strictEqual(fixture.base_commit, '4521db406554d70dcaa61d907cf2497d2bd40bcc');
        let ten = await runSend(10);
        let thousand = await runSend(1000);

        assert.strictEqual(ten.status, 'valid');
        assert.strictEqual(thousand.status, 'valid');
        assert.ok(thousand.statementCount <= 2 * ten.statementCount,
            `1,000 legs used ${thousand.statementCount} statements; 10 legs used ${ten.statementCount}`);

        for(const [count, result] of [[10, ten], [1000, thousand]]){
            assert.deepStrictEqual(result.rows, fixture.cases[String(count)]);
            assertBulkStatementShape(result, count);
        }
    });

    it('keeps every identical invalid leg in the batched SEND rows', async function () {
        let result = await runSend(2, { amount: '1.0', repeatDestination: true });
        let expected = {
            action_index: 4002,
            tick: 'TEST',
            amount: '1.0',
            destination: destination(0),
            memo: '',
            status: 'invalid: AMOUNT (format)'
        };

        assert.strictEqual(result.status, 'invalid: AMOUNT (format)');
        assert.deepStrictEqual(result.rows.sends, [expected, expected]);
        assert.strictEqual(result.statements.filter((sql) => sql.startsWith('INSERT INTO sends')).length, 1);
    });

    it('chunks controller policy statements while running every leg guard', async function () {
        let ten = await runSend(10, { controllers: true });
        let thousand = await runSend(1000, { controllers: true });

        assert.ok(thousand.statementCount <= 2 * ten.statementCount,
            `controlled 1,000 legs used ${thousand.statementCount} statements; 10 legs used ${ten.statementCount}`);
        assert.strictEqual(ten.guardCalls, 30);
        assert.strictEqual(thousand.guardCalls, 3000);
        for(const [count, result] of [[10, ten], [1000, thousand]]){
            assert.strictEqual(result.statements.filter((sql) => sql.includes('FROM token_controllers')).length, 1);
            assert.strictEqual(result.statements.filter((sql) => sql.includes('FROM address_controllers')).length,
                Math.ceil((count + 1) / 500));
            assert.strictEqual(result.statements.filter((sql) => sql.includes('one controller policy')).length, 0);
        }
    });
});
