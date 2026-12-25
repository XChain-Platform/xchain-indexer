'use strict';

// SPDX-License-Identifier: AGPL-3.0-or-later

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const crypto = require('crypto');
const path = require('path');
const childProcess = require('child_process');
const Module = require('module');
const sinon = require('sinon');
const Utility = require('../../../src/utility');
const Database = require('../../../src/db');
const statusActionCache = require('../../../src/db/index_tables/status_action_cache');
const gateRegistry = require('../../../src/consensus/gate_registry');

function loadBlockParse(){
    if(!process.env.CACHEFIX_BASELINE_SHA)
        return require('../../../src/XChainIndexer/block_parse');
    const filename = require.resolve('../../../src/XChainIndexer/block_parse');
    const source = childProcess.execFileSync('git', [
        'show', process.env.CACHEFIX_BASELINE_SHA + ':src/XChainIndexer/block_parse.js'
    ], { cwd: path.resolve(__dirname, '../../..'), encoding: 'utf8' });
    const loaded = new Module(filename, module);
    loaded.filename = filename;
    loaded.paths = Module._nodeModulePaths(path.dirname(filename));
    loaded._compile(source, filename);
    return loaded.exports;
}

const blockParse = loadBlockParse();

const HEIGHTS = { BTC: 982200, LTC: 3238700, DOGE: 6519700 };
const SAVEPOINT_ROWS = gateRegistry.get(statusActionCache.ACTIVATION_GATE);
const TESTNET_HEIGHTS = Object.fromEntries(Object.keys(HEIGHTS)
    .map(coin => [coin, SAVEPOINT_ROWS[coin + ':testnet']]));
const DEPTH4_STATUS = 'failed';

function makeStore(){
    return { rows: new Map(), nextId: 1 };
}

function makeDb(coin, store, network = 'mainnet'){
    const config = { NETWORK: network, COIN: coin, BALANCE_DELTA_MODE: 'on' };
    const db = new Database('127.0.0.1', 3306, 'cache_boundary', 'u', 'p', {
        config,
        util: new Utility()
    });
    let savepointRows = null;
    const connection = {
        beginTransaction: sinon.stub().resolves(),
        commit: sinon.stub().resolves(),
        rollback: sinon.stub().callsFake(async () => { store.rows.clear(); }),
        release: sinon.stub().resolves(),
        query: sinon.stub().callsFake(async (sql) => {
            if(/^SAVEPOINT /.test(sql)) savepointRows = new Map(store.rows);
            if(/^ROLLBACK TO SAVEPOINT /.test(sql)) store.rows = new Map(savepointRows);
            return [];
        })
    };
    sinon.stub(db, 'getConnection').resolves(connection);
    sinon.stub(db, 'doQuery').callsFake(async (sql, args) => {
        const match = /index_(statuses|actions)/.exec(sql);
        if(!match) return [];
        const key = match[1] + ':' + args[0];
        if(/^\s*INSERT/i.test(sql)){
            if(!store.rows.has(key)) store.rows.set(key, store.nextId++);
            return {};
        }
        return store.rows.has(key) ? [{ id: store.rows.get(key) }] : [];
    });
    return { db, config };
}

async function openBlock(db, config, height){
    return blockParse.openBlockTransaction.call({ indexerDb: db, config }, height);
}

async function seedBelowBoundary(coin, mode){
    const store = makeStore();
    const made = makeDb(coin, store);
    const db = made.db;
    await db.beginTransaction();
    db.blockIndex = HEIGHTS[coin] - 2;
    if(mode === 'savepoint') await db.createSavepoint('depth4');
    await db.createStatus(DEPTH4_STATUS);
    await db.createAction('CALLBACK');
    if(mode === 'savepoint') await db.rollbackToSavepoint('depth4');
    if(mode === 'block') await db.rollbackTransaction();
    else await db.commitTransaction();
    return { store, db, config: made.config };
}

function hashes(statusId, actionId){
    const contractHash = crypto.createHash('sha256')
        .update(JSON.stringify({ status_id: statusId, action_id: actionId })).digest('hex');
    return {
        contract_hash: contractHash,
        block_merkle_root: crypto.createHash('sha256').update(contractHash).digest('hex')
    };
}

async function resolveAt(coin, mode, restart, height){
    const seeded = await seedBelowBoundary(coin, mode);
    const made = restart ? makeDb(coin, seeded.store) : { db: seeded.db, config: seeded.config };
    if(height === HEIGHTS[coin]){
        await openBlock(made.db, made.config, height - 1);
        await made.db.commitTransaction();
    }
    await openBlock(made.db, made.config, height);
    const statusId = await made.db.createStatus(DEPTH4_STATUS);
    const actionId = await made.db.createAction('CALLBACK');
    await made.db.commitTransaction();
    return {
        status: DEPTH4_STATUS,
        action: 'CALLBACK',
        statusId,
        actionId,
        statusRow: seeded.store.rows.get('statuses:' + DEPTH4_STATUS),
        actionRow: seeded.store.rows.get('actions:CALLBACK'),
        hashes: hashes(statusId, actionId)
    };
}

async function replayAtActivation(restart){
    const store = makeStore();
    const first = makeDb('BTC', store);
    await openBlock(first.db, first.config, HEIGHTS.BTC);
    await first.db.createStatus(DEPTH4_STATUS);
    await first.db.createAction('CALLBACK');
    await first.db.rollbackTransaction();

    const made = restart ? makeDb('BTC', store) : first;
    if(!restart){
        made.db._statusActionIdCache.committed.status.set(DEPTH4_STATUS, 1);
        made.db._statusActionIdCache.committed.action.set('CALLBACK', 2);
    }
    await openBlock(made.db, made.config, HEIGHTS.BTC);
    const statusId = await made.db.createStatus(DEPTH4_STATUS);
    const actionId = await made.db.createAction('CALLBACK');
    await made.db.commitTransaction();
    return {
        rows: Array.from(store.rows.entries()),
        hashes: hashes(statusId, actionId)
    };
}

describe('savepoint cache activation block @regression @tier1', function(){
    afterEach(() => sinon.restore());

    for(const coin of Object.keys(HEIGHTS)){
        it('makes straight and restarted depth4 status ids equal at the ' + coin + ' mainnet height', async function(){
            const straight = await resolveAt(coin, 'savepoint', false, HEIGHTS[coin]);
            sinon.restore();
            const restarted = await resolveAt(coin, 'savepoint', true, HEIGHTS[coin]);
            assert.deepStrictEqual(straight, restarted);
            assert.strictEqual(straight.statusId, straight.statusRow);
            assert.strictEqual(straight.actionId, straight.actionRow);
            assert.match(straight.hashes.contract_hash, /^[0-9a-f]{64}$/);
            assert.match(straight.hashes.block_merkle_root, /^[0-9a-f]{64}$/);
        });
    }

    it('drops status and action ids before the activation block does any work', async function(){
        const made = makeDb('BTC', makeStore());
        made.db._statusActionIdCache.committed.status.set('orphaned', 41);
        made.db._statusActionIdCache.committed.action.set('ORPHANED', 42);
        made.db._statusActionIdCache.pending.status.set('pending', 43);
        made.db._statusActionIdCache.pending.action.set('PENDING', 44);
        await openBlock(made.db, made.config, HEIGHTS.BTC);
        assert.strictEqual(made.db._statusActionIdCache.committed.status.size, 0);
        assert.strictEqual(made.db._statusActionIdCache.committed.action.size, 0);
        assert.strictEqual(made.db._statusActionIdCache.pending.status.size, 0);
        assert.strictEqual(made.db._statusActionIdCache.pending.action.size, 0);
        await made.db.rollbackTransaction();
    });

    it('drops the ids again when a reorg crosses back and replays the activation block', async function(){
        const made = makeDb('BTC', makeStore());
        await openBlock(made.db, made.config, HEIGHTS.BTC);
        made.db._statusActionIdCache.committed.status.set('first-pass', 50);
        await made.db.rollbackTransaction();
        made.db._statusActionIdCache.committed.status.set('orphaned-after-boundary', 51);
        await openBlock(made.db, made.config, HEIGHTS.BTC);
        assert.strictEqual(made.db._statusActionIdCache.committed.status.size, 0);
        await made.db.rollbackTransaction();
    });

    it('clears again when rollback replays the activation block', async function(){
        const straight = await replayAtActivation(false);
        sinon.restore();
        const restarted = await replayAtActivation(true);
        assert.deepStrictEqual(straight, restarted);
    });

    it('clears at each testnet activation and leaves its prior block unchanged', async function(){
        for(const [coin, height] of Object.entries(TESTNET_HEIGHTS)){
            assert.ok(Number.isSafeInteger(height) && height > 0, coin + ' testnet height');
            const made = makeDb(coin, makeStore(), 'testnet');
            made.db._statusActionIdCache.committed.status.set('below-' + coin, 65);
            await openBlock(made.db, made.config, height - 1);
            assert.strictEqual(made.db._statusActionIdCache.committed.status.size, 1);
            await made.db.rollbackTransaction();
            await openBlock(made.db, made.config, height);
            assert.strictEqual(made.db._statusActionIdCache.committed.status.size, 0);
            await made.db.rollbackTransaction();
            sinon.restore();
        }
    });

    it('clears at regtest genesis and only on its activation block', async function(){
        const made = makeDb('BTC', makeStore(), 'regtest');
        made.db._statusActionIdCache.committed.status.set('pre-genesis', 60);
        await openBlock(made.db, made.config, 0);
        assert.strictEqual(made.db._statusActionIdCache.committed.status.size, 0);
        await made.db.rollbackTransaction();
        made.db._statusActionIdCache.committed.status.set('after-genesis', 61);
        await openBlock(made.db, made.config, 1);
        assert.strictEqual(made.db._statusActionIdCache.committed.status.get('after-genesis'), 61);
        await made.db.rollbackTransaction();
    });

    it('handles a server starting one before, exactly at, and one after the height', async function(){
        for(const offset of [-1, 0, 1]){
            const made = makeDb('BTC', makeStore());
            made.db._statusActionIdCache.committed.status.set('startup-' + offset, 70 + offset);
            await openBlock(made.db, made.config, HEIGHTS.BTC + offset);
            const size = made.db._statusActionIdCache.committed.status.size;
            assert.strictEqual(size, offset === 0 ? 0 : 1, 'offset ' + offset);
            await made.db.rollbackTransaction();
        }
    });

    it('clears the shared API view cache with the block-processing instance', async function(){
        const made = makeDb('BTC', makeStore());
        const view = made.db.apiView();
        assert.strictEqual(view._statusActionIdCache, made.db._statusActionIdCache);
        view._statusActionIdCache.committed.status.set('api-read', 80);
        await openBlock(made.db, made.config, HEIGHTS.BTC);
        assert.strictEqual(view._statusActionIdCache.committed.status.size, 0);
        await made.db.rollbackTransaction();
    });

    it('keeps separately constructed Database caches instance-local', async function(){
        const first = makeDb('BTC', makeStore());
        const second = makeDb('BTC', makeStore());
        first.db._statusActionIdCache.committed.status.set('first', 90);
        second.db._statusActionIdCache.committed.status.set('second', 91);
        await openBlock(first.db, first.config, HEIGHTS.BTC);
        assert.strictEqual(first.db._statusActionIdCache.committed.status.size, 0);
        assert.strictEqual(second.db._statusActionIdCache.committed.status.get('second'), 91);
        await first.db.rollbackTransaction();
        await openBlock(second.db, second.config, HEIGHTS.BTC);
        assert.strictEqual(second.db._statusActionIdCache.committed.status.size, 0);
        await second.db.rollbackTransaction();
    });

    it('does not clear any cache lifetime below or above the boundary', async function(){
        const clear = sinon.spy(statusActionCache, 'clearAll');
        for(const offset of [-1, 1]){
            const made = makeDb('BTC', makeStore());
            const cache = made.db._statusActionIdCache;
            cache.committed.status.set('status-' + offset, 100 + offset);
            cache.committed.action.set('action-' + offset, 110 + offset);
            cache.pending.status.set('pending-status-' + offset, 120 + offset);
            cache.pending.action.set('pending-action-' + offset, 130 + offset);
            await openBlock(made.db, made.config, HEIGHTS.BTC + offset);
            assert.strictEqual(cache.committed.status.size, 1);
            assert.strictEqual(cache.committed.action.size, 1);
            assert.strictEqual(cache.pending.status.size, 1);
            assert.strictEqual(cache.pending.action.size, 1);
            await made.db.rollbackTransaction();
        }
        assert.strictEqual(clear.callCount, 0);
    });
});

describe('status cache behavior below activation @regression @tier1', function(){
    afterEach(() => sinon.restore());

    it('differs after a rolled-back savepoint when only one process restarts', async function(){
        const straight = await resolveAt('BTC', 'savepoint', false, HEIGHTS.BTC - 1);
        sinon.restore();
        const restarted = await resolveAt('BTC', 'savepoint', true, HEIGHTS.BTC - 1);
        assert.notDeepStrictEqual(straight, restarted);
        assert.notStrictEqual(straight.statusId, straight.statusRow);
        assert.notStrictEqual(straight.actionId, straight.actionRow);
        assert.strictEqual(restarted.statusId, restarted.statusRow);
        assert.strictEqual(restarted.actionId, restarted.actionRow);
    });

    it('does not differ after a rolled-back block', async function(){
        const straight = await resolveAt('BTC', 'block', false, HEIGHTS.BTC - 1);
        sinon.restore();
        const restarted = await resolveAt('BTC', 'block', true, HEIGHTS.BTC - 1);
        assert.deepStrictEqual(straight, restarted);
    });

    it('does not differ after a normal committed write', async function(){
        const straight = await resolveAt('BTC', 'normal', false, HEIGHTS.BTC - 1);
        sinon.restore();
        const restarted = await resolveAt('BTC', 'normal', true, HEIGHTS.BTC - 1);
        assert.deepStrictEqual(straight, restarted);
    });
});
