'use strict';

// SPDX-License-Identifier: AGPL-3.0-or-later

const assert = require('assert');
const sinon = require('sinon');
const Utility = require('../../../../src/utility');
const controllers = require('../../../../src/db/database/controllers_vm');
const blockReads = require('../../../../src/db/database/block_reads');
const tickers = require('../../../../src/db/index_tables/tickers');
const misc = require('../../../../src/db/misc');
const balances = require('../../../../src/db/balances');
const statusCache = require('../../../../src/db/index_tables/status_action_cache');
const registry = require('../../../../src/consensus/gate_registry');
const { UNARMED } = require('../../../../src/protocol_changes/core');
const { enforceTouchedSet } = require('../../../../src/state_commitment/touch_guards');
const { PersistentSMT, MemoryNodeStore, EMPTY_ROOT_HEX } = require('../../../../src/state_commitment/persistent_smt');
const { leafOrNull } = require('../../../../src/state_commitment/leaf_values');
const M = require('../../../../src/consensus/merkle');

const GATE = 'savepoint_cache_invalidation_activation.SAVEPOINT_CACHE_INVALIDATION_ACTIVATION';

function makeDb(network = 'regtest', height = 0){
    const db = Object.assign({}, controllers, tickers, misc, balances);
    Object.assign(db, {
        config: { NETWORK: network, COIN: 'BTC', BALANCE_DELTA_MODE: 'on' },
        blockIndex: height,
        util: new Utility(),
        assertTxNotFenced: sinon.stub(),
        invalidateRecoveryPendingProbe: sinon.stub(),
        clearSmtNameCaches: blockReads.clearSmtNameCaches,
        transactionConnection: { query: sinon.stub().resolves([]) },
        _smtTouched: new Set(),
        _balanceDelta: new Map(),
        _statusActionIdCache: {
            committed: { status: new Map([['valid', 1]]), action: new Map([['SEND', 1]]) },
            pending: { status: new Map([['pending', 2]]), action: new Map([['PENDING', 2]]) },
        },
        liveAddress: 'address-before',
        liveTick: 'TICKBEFORE',
        createAddress: async () => 7,
        createTicker: async () => 9,
        getTokenDecimalPrecision: async () => 8,
        doQuery: sinon.stub().resolves([]),
    });
    db.doQueryStrict = sinon.stub().callsFake(async (sql) => {
        if(sql.includes('FROM index_addresses')) return [{ address: db.liveAddress }];
        if(sql.includes('FROM index_tickers')) return [{ tick: db.liveTick }];
        throw new Error('Unexpected strict query: ' + sql);
    });
    return db;
}

async function writeCredit(db, index, amount){
    await db.createLedgerChangeRecord('credits', index, db.liveTick, amount, db.liveAddress);
}

async function reassignAfterRollback(db){
    await db.createSavepoint('effect');
    await writeCredit(db, 1, '3');
    await db.rollbackToSavepoint('effect');
    db.liveAddress = 'address-after';
    db.liveTick = 'TICKAFTER';
    await writeCredit(db, 2, '5');
}

async function rootForTouched(touched){
    const smt = new PersistentSMT(new MemoryNodeStore());
    let root = EMPTY_ROOT_HEX;
    for(const entry of touched){
        const [address, tick] = entry.split('\t');
        const net = entry === 'address-after\tTICKAFTER' ? '5' : '0';
        root = await smt.update(root, M.balanceKey('BTC', 'regtest', address, tick), leafOrNull(net));
    }
    return root;
}

describe('savepoint cache activation boundary @regression @tier1', function(){
    afterEach(() => sinon.restore());

    it('uses the v1.0.13 public heights and activates regtest from zero', function(){
        const heights = {
            mainnet: { BTC: 982272, LTC: 3238988, DOGE: 6520420 },
            testnet: { BTC: 169121, LTC: 5206175, DOGE: 68219171 },
        };
        assert.strictEqual(registry.get(GATE).mainnet, UNARMED);
        assert.strictEqual(registry.get(GATE).testnet, UNARMED);
        assert.strictEqual(registry.get(GATE).regtest, 0);
        for(const coin of ['BTC', 'LTC', 'DOGE']){
            for(const [network, coins] of Object.entries(heights)){
                assert.strictEqual(registry.activeAt(GATE, network, coin, coins[coin] - 1, null), false);
                assert.strictEqual(registry.activeAt(GATE, network, coin, coins[coin], null), true);
            }
            assert.strictEqual(registry.activeAt(GATE, 'regtest', coin, -1, null), false);
            assert.strictEqual(registry.activeAt(GATE, 'regtest', coin, 0, null), true);
        }
    });

    it('preserves legacy memos and the guard refusal below activation', async function(){
        const db = makeDb('regtest', -1);
        const deltas = db._balanceDelta;
        await reassignAfterRollback(db);
        assert.deepStrictEqual([...db._smtTouched], ['address-before\tTICKBEFORE']);
        assert.strictEqual(db._balanceDelta, deltas);
        assert.strictEqual(statusCache.read(db._statusActionIdCache, 'status', 'pending', true), 2);
        await assert.rejects(enforceTouchedSet(db, 1, db._smtTouched,
            new Set(['address-after\tTICKAFTER'])), /touched-set guard FAILED/);
    });

    it('resolves reused address and ticker ids after activation', async function(){
        const db = makeDb();
        await reassignAfterRollback(db);
        assert.deepStrictEqual([...db._smtTouched], ['address-before\tTICKBEFORE', 'address-after\tTICKAFTER']);
        await enforceTouchedSet(db, 1, db._smtTouched, new Set(['address-after\tTICKAFTER']));
        assert.strictEqual(db._balanceDelta, null);
        assert.strictEqual(db.invalidateRecoveryPendingProbe.callCount, 1);
        sinon.assert.calledWithExactly(db.transactionConnection.query, 'ROLLBACK TO SAVEPOINT effect');
    });

    it('demonstrates why invalidation needs a gate for historical roots', async function(){
        const legacy = makeDb('regtest', -1);
        const active = makeDb();
        await reassignAfterRollback(legacy);
        await reassignAfterRollback(active);
        const oldRoot = await rootForTouched(legacy._smtTouched);
        const newRoot = await rootForTouched(active._smtTouched);
        assert.strictEqual(oldRoot, EMPTY_ROOT_HEX);
        assert.notStrictEqual(newRoot, oldRoot);
        assert.strictEqual(newRoot, await rootForTouched(new Set(['address-after\tTICKAFTER'])));
    });
});

describe('savepoint cache lifecycle @regression @tier1', function(){
    afterEach(() => sinon.restore());

    it('clears pending status and action ids while retaining committed ids', async function(){
        const db = makeDb();
        await db.rollbackToSavepoint('effect');
        for(const kind of ['status', 'action']){
            assert.strictEqual(db._statusActionIdCache.pending[kind].size, 0);
            assert.strictEqual(db._statusActionIdCache.committed[kind].size, 1);
        }
    });

    it('falls back to the surviving ledger when balance deltas are invalidated', async function(){
        const db = makeDb();
        await writeCredit(db, 1, '3');
        db.getAddressTableBalances = sinon.stub().resolves({ 9: '10' });
        db.getAddressBalances = sinon.stub().resolves({ 9: '10' });
        await db.rollbackToSavepoint('effect');
        await db.updateAddressBalance(7);
        sinon.assert.calledOnce(db.getAddressBalances);
        sinon.assert.notCalled(db.getAddressTableBalances);
        assert.deepStrictEqual(db.doQuery.lastCall.args[1], ['9', 7, '10']);
    });

    it('invalidates caches even when the rollback query rejects and preserves the error', async function(){
        const db = makeDb();
        await writeCredit(db, 1, '3');
        const failure = new Error('rollback fault');
        db.transactionConnection.query.rejects(failure);
        await assert.rejects(db.rollbackToSavepoint('effect'), error => error === failure);
        assert.strictEqual(db._smtAddressNameCache, null);
        assert.strictEqual(db._smtTickNameCache, null);
        assert.strictEqual(db._balanceDelta, null);
        assert.strictEqual(db._statusActionIdCache.pending.status.size, 0);
        assert.strictEqual(db._statusActionIdCache.pending.action.size, 0);
    });

    it('retains memos when releasing a savepoint', async function(){
        const db = makeDb();
        await writeCredit(db, 1, '3');
        const deltas = db._balanceDelta;
        await db.releaseSavepoint('effect');
        assert.strictEqual(db._smtAddressNameCache.get(7), 'address-before');
        assert.strictEqual(db._smtTickNameCache.get(9), 'TICKBEFORE');
        assert.strictEqual(db._balanceDelta, deltas);
        assert.strictEqual(db._statusActionIdCache.pending.status.size, 1);
    });
});

describe('savepoint cache context guards @regression @tier1', function(){
    afterEach(() => sinon.restore());

    it('switches behavior at a future activation height using the registry predicate', async function(){
        sinon.stub(registry.registry, 'read').callThrough().withArgs(GATE)
            .returns({ mainnet: 42, testnet: UNARMED, regtest: 0 });
        for(const [height, expected] of [[41, false], [42, true]]){
            const db = makeDb('mainnet', height);
            await reassignAfterRollback(db);
            assert.strictEqual(db._smtTouched.has('address-after\tTICKAFTER'), expected);
            assert.strictEqual(db._balanceDelta === null, expected);
        }
    });

    it('keeps caches unchanged for missing block context and inactive networks', async function(){
        for(const [network, height] of [['mainnet', 100], ['testnet', 100], ['regtest', null]]){
            const db = makeDb(network, height);
            await writeCredit(db, 1, '3');
            await db.rollbackToSavepoint('effect');
            assert.strictEqual(db._smtAddressNameCache.get(7), 'address-before');
            assert.ok(db._balanceDelta instanceof Map);
        }
    });

    it('does not invalidate anything when fenced or without a transaction', async function(){
        const db = makeDb();
        await writeCredit(db, 1, '3');
        db.assertTxNotFenced.throws(new Error('fenced'));
        await assert.rejects(db.rollbackToSavepoint('effect'), /fenced/);
        sinon.assert.notCalled(db.transactionConnection.query);
        db.assertTxNotFenced.resetBehavior();
        db.transactionConnection = null;
        await assert.rejects(db.rollbackToSavepoint('effect'), /requires an active transaction/);
        assert.strictEqual(db._smtAddressNameCache.get(7), 'address-before');
    });
});
