// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

const assert = require('assert');
const sinon = require('sinon');

const HubDbSync = require('../../../../../src/hub/hub_db_sync.js');
const connections = require('../../../../../src/db/database/connections.js');
const capabilities = require('../../../../../src/db/capabilities/index.js');
const { txEpochStore } = require('../../../../../src/db/shared.js');
const { getLogger } = require('../../../../../src/observability/index.js');
const {
    CAPABILITY_PROOF_DEFERRED,
    COVERAGE_HOLD_MAX_MS,
    capabilityReadHeld
} = require('../../../../../src/consensus/capability_snapshot_proof/held_read.js');

const DOGE_BLOCK = 6319000;
const ANCHOR = 282;
const BTC_TIP = 300;
const TABLE_HEIGHT = 250;

function coverageHeights(coverage) {
    const heights = { attestation_responses: { BTC: TABLE_HEIGHT } };
    if(coverage !== undefined) heights.capability_snapshots = { BTC: coverage };
    return heights;
}

function makeSync() {
    const hubDb = { doQuery: sinon.stub().resolves([]) };
    const sync = new HubDbSync(hubDb, { hubUrl: 'enabled', network: 'regtest' });
    sync.network = 'regtest';
    sync.coin = 'DOGE';
    sync.adoptReadyFrame({}, { type: 'ready', hub_instance_id: 'hub-a', max_ids: {},
        heights: coverageHeights(ANCHOR - 1), capability_coverage: 1, btc_tip: BTC_TIP });
    sync.noteHeights(coverageHeights(ANCHOR - 1));
    sync._bootstrapDrained = true;
    return sync;
}

function heartbeat(sync, fields, coverage) {
    sync.handleWatermarkFrame(Object.assign({ type: 'watermark', ts: Date.now(),
        heights: coverageHeights(coverage) }, fields));
}

function makeDb(sync) {
    const mirror = { doQueryStrict: sinon.stub().resolves([]) };
    const indexer = {
        hubDbSync: sync,
        capabilityProofBarrierBlock: DOGE_BLOCK,
        capabilityProofBarrierSkipped: true,
        capabilityProofHeldRead: null
    };
    const db = Object.assign({
        indexer: indexer,
        config: { COIN: 'DOGE', VALIDATOR_QUERY_LIMIT: 1000 },
        util: { throwError(e) { throw e; } },
        mirrorDb() { return mirror; }
    }, connections, capabilities);
    return { db, mirror };
}

function inBlock(fn) {
    return txEpochStore.run({ owner: {}, epoch: 1, consensus: true }, fn);
}

async function keepsReadsOffThePartialMirror() {
    const sync = makeSync();
    const { db, mirror } = makeDb(sync);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true);
    this.clock.tick(COVERAGE_HOLD_MAX_MS * 10);
    assert.strictEqual(capabilityReadHeld(sync, 'price', ANCHOR, DOGE_BLOCK), true);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true);
    let thrown = null;
    try { await inBlock(() => db.getCapabilitySnapshotWeights('attestation', ANCHOR)); }
    catch(e) { thrown = e; }
    assert.strictEqual(thrown && thrown.code, CAPABILITY_PROOF_DEFERRED);
    assert.strictEqual(mirror.doQueryStrict.callCount, 0);
}

function raisesOneAlarmAcrossReadsAndAnchors() {
    const sync = makeSync();
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true);
    this.clock.tick(COVERAGE_HOLD_MAX_MS);
    assert.strictEqual(capabilityReadHeld(sync, 'price', ANCHOR + 1, DOGE_BLOCK), true);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true);
    assert.strictEqual(this.alarm.callCount, 1);
    assert.match(String(this.alarm.firstCall.args[0]), /keeps deferring until capability coverage reaches/);
    const restarted = makeSync();
    assert.strictEqual(capabilityReadHeld(restarted, 'attestation', ANCHOR, DOGE_BLOCK), true);
    assert.strictEqual(this.alarm.callCount, 1, 'a restart starts a new diagnostic clock');
}

async function releasesOnlyAfterCoverageArrives() {
    const sync = makeSync();
    const { db, mirror } = makeDb(sync);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true);
    this.clock.tick(COVERAGE_HOLD_MAX_MS * 10);
    sync.noteHeights(coverageHeights(ANCHOR));
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), false);
    const rows = await inBlock(() => db.getCapabilitySnapshotWeights('attestation', ANCHOR));
    assert.deepStrictEqual(rows, []);
    assert.strictEqual(mirror.doQueryStrict.callCount, 1);
}

function startsANewAlarmAfterRelease() {
    const sync = makeSync();
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true);
    heartbeat(sync, { btc_tip: BTC_TIP }, ANCHOR - 1);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), false);
    heartbeat(sync, { capability_coverage: 1, btc_tip: BTC_TIP }, ANCHOR - 1);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true);
    this.clock.tick(COVERAGE_HOLD_MAX_MS);
    assert.strictEqual(capabilityReadHeld(sync, 'price', ANCHOR, DOGE_BLOCK), true);
    assert.strictEqual(this.alarm.callCount, 1);
}

describe('capability coverage fail-closed activation @regression @tier1', function () {
    beforeEach(function () {
        this.clock = sinon.useFakeTimers({ now: 1700000000000, toFake: ['Date'] });
        this.alarm = sinon.stub(getLogger(), 'error');
    });
    afterEach(function () { sinon.restore(); this.clock.restore(); });

    it('keeps attestation and price reads off a partial mirror after the alarm bound',
        keepsReadsOffThePartialMirror);
    it('raises one alarm across reads and anchors while a fresh sync still holds',
        raisesOneAlarmAcrossReadsAndAnchors);
    it('releases the activated hold only after coverage reaches its anchor',
        releasesOnlyAfterCoverageArrives);
    it('starts a fresh alarm window after an advertisement withdrawal',
        startsANewAlarmAfterRelease);
});
