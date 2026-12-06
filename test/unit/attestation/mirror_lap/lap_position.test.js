// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// Where the ATTEST mirror lap scan keeps its position and when it is in force: the blocks-row
// read and write, createBlock's statements below the activation, an abandoned block's staged
// value, a rollback-and-replay, the activation boundary, and the unarmed prefix pass.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon  = require('sinon');

const Utility      = require('../../../../src/utility.js');
const gateRegistry = require('../../../../src/consensus/gate_registry');
const blockCommit  = require('../../../../src/XChainIndexer/block_commit.js');
const { stubActiveAt } = require('../../../helpers/gate_modules.js');
const { makeDb }   = require('../../db/db_queries.test/helpers/db_stub');
const { LapWorld, hashOf } = require('./helpers/lap_world.js');

const KEY = 'attest_mirror_lap_scan_activation.ATTEST_MIRROR_LAP_SCAN_ACTIVATION';
const CHAIN_RESPONSE_KEY = 'attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_ACTIVATION';
const LAP = { lap_start: 90, lap_rows: 500, after: { block_index: 88, action_index: 4 } };

function gateFrom(height) {
    const stub = stubActiveAt(sinon, KEY, false);
    stub.withArgs(KEY).callsFake((key, network, coin, block) => Number(block) >= height);
    return stub;
}

function hashedDb() {
    const db = makeDb();
    sinon.stub(db, 'getBlockId').resolves(null);
    sinon.stub(db, 'getBlockHashes').resolves({ ledger: { hash: 'a' }, actions: { hash: 'b' },
                                                contracts: { hash: 'c' }, state: { hash: 'd' } });
    sinon.stub(db, 'createTransaction').resolves(1);
    return db;
}

describe('ATTEST mirror lap scan: position and activation', function () {
    this.timeout(120000);
    beforeEach(function () { stubActiveAt(sinon, CHAIN_RESPONSE_KEY, false); });
    afterEach(function () { sinon.restore(); });

    it('reads the previous block row and opens a fresh lap when any position column is NULL', async function () {
        const db = makeDb();
        const dq = sinon.stub(db, 'doQuery').resolves([{ attest_mirror_lap_start: 90, attest_mirror_lap_rows: 500,
            attest_mirror_lap_after_block: 88, attest_mirror_lap_after_action: 4 }]);
        assert.deepStrictEqual(await db.getAttestationMirrorLapCursor(91), LAP);
        assert.ok(/FROM blocks WHERE block_index = \? LIMIT 1/.test(dq.firstCall.args[0]));
        assert.deepStrictEqual(dq.firstCall.args[1], [90]);
        dq.resolves([{ attest_mirror_lap_start: 90, attest_mirror_lap_rows: 500,
                       attest_mirror_lap_after_block: null, attest_mirror_lap_after_action: 4 }]);
        assert.strictEqual(await db.getAttestationMirrorLapCursor(91), null);
        dq.resolves([]);
        assert.strictEqual(await db.getAttestationMirrorLapCursor(91), null);
    });

    it('counts the pending set with the page read predicate', async function () {
        const db = makeDb();
        const dq = sinon.stub(db, 'doQuery').resolves([{ pending: '9001' }]);
        assert.strictEqual(await db.countAttestationRequestsAwaitingMirrorResponse(77), 9001);
        const sql = dq.firstCall.args[0].replace(/\s+/g, ' ');
        assert.ok(sql.includes("ar.version = 0 AND ar.request_status = 'pending' AND ar.deadline_block >= ?"));
        assert.deepStrictEqual(dq.firstCall.args[1], [77]);
    });

    it('createBlock issues only its own statement unless this block staged a lap position', async function () {
        const db = hashedDb();
        const dq = sinon.stub(db, 'doQuery').resolves([]);
        await db.createBlock(100, 1700000000);
        assert.strictEqual(dq.callCount, 1);
        assert.strictEqual(dq.firstCall.args[0],
            'INSERT INTO blocks (block_time, ledger_hash_id, actions_hash_id, contract_hash_id, state_hash_id, block_index) values (?, ?, ?, ?, ?, ?)');
        db.stageAttestationMirrorLapCursor(99, LAP);
        await db.createBlock(100, 1700000000);
        assert.strictEqual(dq.callCount, 2, 'a position staged for another block is never written');
        db.stageAttestationMirrorLapCursor(100, LAP);
        await db.createBlock(100, 1700000000);
        assert.strictEqual(dq.callCount, 4);
        assert.ok(/^UPDATE blocks SET attest_mirror_lap_start = \?/.test(dq.getCall(3).args[0]));
        assert.deepStrictEqual(dq.getCall(3).args[1], [90, 500, 88, 4, 100]);
        db.stageAttestationMirrorLapCursor(101, null);
        await db.createBlock(101, 1700000000);
        assert.deepStrictEqual(dq.getCall(5).args[1], [null, null, null, null, 101], 'an ended lap writes NULLs');
    });

    it('drops the staged position when the block is abandoned', async function () {
        const db = makeDb();
        sinon.stub(db, 'rollbackTransaction').resolves();
        const dq = sinon.stub(db, 'doQuery').resolves([]);
        db.stageAttestationMirrorLapCursor(7, LAP);
        const node = { indexerDb: db, noteBlockFault: sinon.spy(), abandonBlock: blockCommit.abandonBlock };
        await node.abandonBlock(new Error('deferred'), 6);
        await db.writeStagedAttestationMirrorLapCursor(7);
        assert.strictEqual(dq.called, false, 'an abandoned block left a position to write');
    });

    it('replays the same laps and binds after a rollback to an earlier height', async function () {
        const world = new LapWorld();
        const util = new Utility();
        const load = (b) => {
            for (let i = 0; i < 400; i++)
                world.add({ id: hashOf('rb:' + b + ':' + i), block: b, deadline: b + 30, kind: 'inert', relay: true });
            world.add({ id: hashOf('rbv:' + b), block: b, deadline: b + 20, readyAt: b + 1 });
        };
        for (let b = 7000; b < 7015; b++) { load(b); await world.block(util, b); }
        const snap = world.snapshot();
        for (let b = 7015; b < 7030; b++) { load(b); await world.block(util, b); }
        const first = { laps: world.lapHistory.slice(), binds: [...world.binds.entries()] };
        assert.ok(first.laps.some(h => h.lap && JSON.parse(h.lap).lap_start < h.block), 'fixture assumption: laps carry');
        world.restore(snap);
        for (let b = 7015; b < 7030; b++) { load(b); await world.block(util, b); }
        assert.deepStrictEqual(world.lapHistory, first.laps, 'the replay staged different lap positions');
        assert.deepStrictEqual([...world.binds.entries()], first.binds);
    });

    it('runs the prefix pass below the activation and opens a lap at it', async function () {
        gateFrom(8001);
        const world = new LapWorld();
        for (let i = 0; i < 12; i++) world.add({ id: hashOf('act:' + i), block: 7990, deadline: 8100, kind: 'inert' });
        world.add({ id: hashOf('act:victim'), block: 7995, deadline: 8100 });
        const util = new Utility();
        await world.block(util, 8000);
        assert.strictEqual(world.binds.size, 0, 'below the activation the inert prefix holds every slot');
        assert.strictEqual(world.dispatches.length, 10);
        assert.strictEqual(world.lapHistory[0].lap, null);
        await world.block(util, 8001);
        assert.strictEqual(world.binds.get(hashOf('act:victim')), 8001, 'the lap opened at the activation binds it');
    });

    it('never touches lap reads below activation and publishes the network thresholds', async function () {
        gateFrom(Infinity);
        const world = new LapWorld();
        for (let i = 0; i < 3; i++) world.add({ id: hashOf('un:' + i), block: 10, deadline: 50 });
        const db = Object.assign(world.db(), {
            getAttestationMirrorLapCursor: sinon.stub().rejects(new Error('lap read below activation')),
            countAttestationRequestsAwaitingMirrorResponse: sinon.stub().rejects(new Error('lap count below activation')),
            stageAttestationMirrorLapCursor: sinon.stub().throws(new Error('lap stage below activation')),
        });
        await new Utility().processAttestationResponses(world.actions(), db, 20, 1700000000);
        assert.strictEqual(world.binds.size, 3);
        sinon.restore();
        assert.strictEqual(gateRegistry.activeAt(KEY, 'mainnet', null, 0, null), true);
        assert.strictEqual(gateRegistry.activeAt(KEY, 'testnet', null, 165099, null), false);
        assert.strictEqual(gateRegistry.activeAt(KEY, 'testnet', null, 165100, null), true);
        assert.strictEqual(gateRegistry.activeAt(KEY, 'regtest', null, 0, null), true);
    });
});
