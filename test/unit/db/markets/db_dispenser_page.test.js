'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { getTestConfig } = require('../../../fixtures/config.js');
const Utility = require('../../../../src/utility.js');
const Database = require('../../../../src/db/index.js');

function database(){
    const config = getTestConfig();
    config.COIN = 'BTC';
    config.NETWORK = 'regtest';
    const util = new Utility();
    util.config.COIN = 'BTC';
    util.config.NETWORK = 'regtest';
    return new Database('127.0.0.1', 3306, 'test', 'u', 'p', { config, util });
}

function baseRow(actionIndex){
    return {
        action_index: actionIndex, give_tick: 'GIVE', give_amount: '1', give_ownership: 0,
        get_coin: 'BTC', get_tick: 'PAY', get_amount: '1', give_escrow: '10',
        source: 'owner', get_address: 'payee', expiration: null, allow_list: null,
        block_list: null, fiat: null, fiat_amount: null, oracle_address: null, memo: null,
        status: 'valid', dispenser_status: 'open', block_index: 1, block_time: 1,
    };
}

describe('dispenser settlement page reads @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    for(const size of [10, 100]){
        it('reads ' + size + ' dispenser details in three statements, never one per dispenser', async function(){
            const db = database();
            const ids = Array.from({ length: size }, (_, i) => i + 1);
            const calls = [];
            sinon.stub(db, 'doQuery').callsFake(async (sql, args) => {
                calls.push({ sql, args });
                if(/FROM\s+dispensers d1/.test(sql)) return ids.map(baseRow);
                return [];
            });

            const page = await db.getDispenserInfoPage('BTC', ids, 1000, 1);

            assert.strictEqual(page.size, size);
            assert.strictEqual(calls.length, 3);
            assert.ok(calls.every(call => !/=\?\s+LIMIT 1/.test(call.sql)));
        });
    }

    it('counts a refill whose block row is not written yet and leaves its edits for the next block', async function(){
        const db = database();
        const refill = { dispenser_action_index: 1, give_escrow: '30', expiration: 500, allow_list: 7, block_list: 8, block_index: null };
        const calls = [];
        sinon.stub(db, 'doQuery').callsFake(async (sql) => {
            calls.push(sql.replace(/\s+/g, ' '));
            if(/FROM\s+dispensers d1/.test(sql)) return [baseRow(1)];
            return /FROM\s+dispenser_edits/.test(sql) ? [refill] : [];
        });

        const dispenser = (await db.getDispenserInfoPage('BTC', [1], 1000, 1)).get(1);

        assert.strictEqual(String(dispenser.GIVE_REMAINING), '40');
        assert.strictEqual(dispenser.EXPIRATION, 0);
        assert.strictEqual(dispenser.ALLOW_LIST, 0);
        assert.strictEqual(dispenser.BLOCK_LIST, 0);
        assert.match(calls.find(sql => /dispenser_edits/.test(sql)), /LEFT JOIN blocks/);
    });

    it('reads the ordered candidate set once with no cursor and preserves staged filtering', async function(){
        const db = database();
        const calls = [];
        sinon.stub(db, 'createCoin').resolves(1);
        sinon.stub(db, 'createTicker').resolves(2);
        sinon.stub(db, 'createAddress').resolves(3);
        sinon.stub(db, 'doQuery').callsFake(async (sql, args) => {
            calls.push({ sql, args });
            return Array.from({ length: 101 }, (_, i) => ({
                action_index: i + 1, get_amount: i === 100 ? '1' : '2', fiat_id: null,
            }));
        });
        const rows = await db.findMatchingDispensers({
            COIN: 'BTC', COIN_TICK: 'PAY', COIN_DESTINATION: 'payee',
            COIN_AMOUNT: '1', BLOCK_INDEX: 1, BLOCK_TIME: 1,
        });

        assert.deepStrictEqual(Array.from(rows), [101]);
        assert.strictEqual(rows.rawCandidateCount, 101);
        assert.strictEqual(calls.length, 1);
        const sql = calls[0].sql.replace(/\s+/g, ' ');
        assert.doesNotMatch(sql, /d1\.action_index>\?/);
        assert.match(sql, /ORDER BY d1\.action_index ASC/);
        assert.doesNotMatch(sql, /LIMIT \?/);
    });

    it('bounds a contract candidate read without introducing a cursor', async function(){
        const db = database();
        const calls = [];
        sinon.stub(db, 'createCoin').resolves(1);
        sinon.stub(db, 'createTicker').resolves(2);
        sinon.stub(db, 'createAddress').resolves(3);
        sinon.stub(db, 'doQuery').callsFake(async (sql, args) => {
            calls.push({ sql, args });
            return Array.from({ length: 8 }, (_, i) => ({
                action_index: i + 1, get_amount: '1', fiat_id: null,
            }));
        });

        const rows = await db.findMatchingDispensers({
            COIN: 'BTC', COIN_TICK: 'PAY', COIN_DESTINATION: 'payee',
            COIN_AMOUNT: '1000', BLOCK_INDEX: 1, BLOCK_TIME: 1,
        }, { rawLimit: 8 });

        assert.strictEqual(rows.rawCandidateCount, 8);
        const sql = calls[0].sql.replace(/\s+/g, ' ');
        assert.doesNotMatch(sql, /d1\.action_index>\?/);
        assert.match(sql, /ORDER BY d1\.action_index ASC LIMIT \?/);
        assert.deepStrictEqual(calls[0].args.slice(-1), [8]);
    });
});
