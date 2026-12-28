// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// Pin the coverage hold: an advertising hub holds a stake read above its coverage entry or
// with no entry, bounded by the BTC tip the hub sends. After activation the elapsed-time
// boundary raises one alarm but never releases the read; below activation the legacy lapse
// remains byte-identical.

'use strict';

const assert = require('assert');
const sinon = require('sinon');

const HubDbSync = require('../../../../../src/hub/hub_db_sync.js');
const mirrorBarriers = require('../../../../../src/XChainIndexer/mirror_barriers.js');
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
const JUNK_ANCHOR = 1e12;

// A mirror on a hub whose ready frame advertises coverage (unless advertise is false) with its
// BTC tip at `tip`, and whose heights map holds a table entry below that tip beside the
// optional capability_snapshots entry.
function makeSync(opts) {
    const o = Object.assign({ advertise: true, tip: BTC_TIP }, opts);
    const hubDb = { doQuery: sinon.stub().resolves([]) };
    const sync = new HubDbSync(hubDb, { hubUrl: 'http://hub.test', network: 'regtest' });
    sync.network = o.network || 'regtest';
    sync.coin = o.coin || 'DOGE';
    sync.waitForSnapshotSync = sinon.stub().resolves(true);
    const heights = { attestation_responses: { BTC: TABLE_HEIGHT } };
    const frame = { type: 'ready', hub_instance_id: 'hub-a', max_ids: {}, heights: heights };
    if (o.advertise) frame.capability_coverage = 1;
    if (o.tip !== null) frame.btc_tip = o.tip;
    sync.adoptReadyFrame({}, frame);
    sync.noteHeights(coverageHeights(o.coverage));
    sync._bootstrapDrained = true;
    return sync;
}

function coverageHeights(coverage) {
    const heights = { attestation_responses: { BTC: TABLE_HEIGHT } };
    if (coverage !== undefined) heights.capability_snapshots = { BTC: coverage };
    return heights;
}

// One watermark heartbeat as the hub sends it, through the frame handler the socket uses.
function heartbeat(sync, fields, coverage) {
    sync.handleWatermarkFrame(Object.assign({ type: 'watermark', ts: Date.now(),
        heights: coverageHeights(coverage) }, fields));
}

function makeIndexer(sync) {
    return Object.assign({
        hubDbSync: sync,
        config: { COIN: 'DOGE', NETWORK: 'regtest' },
        priceSyncTimeoutMs: 60,
        util: { sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) },
        stallReason: null,
        stallClearsAt: null,
        capabilityProofBarrierBlock: null,
        capabilityProofBarrierSkipped: false,
        capabilityProofHeldRead: null
    }, mirrorBarriers);
}

function makeDb(indexer, rows) {
    const mirror = { doQueryStrict: sinon.stub().resolves(rows) };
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

function holdsAboveCoverageOnly() {
    const sync = makeSync({ coverage: ANCHOR - 1 });
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR), true);
    assert.strictEqual(capabilityReadHeld(sync, 'price', String(ANCHOR)), true);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', BTC_TIP), true);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR - 1), false);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR - 100), false);
    assert.strictEqual(capabilityReadHeld(sync, 'cross_chain', ANCHOR), false,
        'cross_chain has its own presence barrier');
}

function holdsOnAbsentEntryFromAdvertisingHub() {
    const sync = makeSync();
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR), true,
        'an advertising hub that has published no coverage has not covered the anchor');
    assert.strictEqual(capabilityReadHeld(sync, 'price', ANCHOR), true);
    sync.noteHeights(null);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR), true,
        'a cleared map does not erase the hub tip');
    sync.resetOnSocketClose();
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR), true,
        'a reconnect does not reopen the race');
}

// The r4 shape: batches anchor at the BTC tip, above every published table height.
function holdsAnAnchorAtTheHubTip() {
    const fresh = makeSync();
    assert.strictEqual(capabilityReadHeld(fresh, 'attestation', BTC_TIP), true,
        'a fresh hub with no coverage holds an anchor at its tip');
    assert.strictEqual(capabilityReadHeld(fresh, 'attestation', TABLE_HEIGHT + 1), true);
    const live = makeSync({ tip: 1000, coverage: 1000 });
    assert.strictEqual(capabilityReadHeld(live, 'price', 1001), false, 'above the tip runs as before');
    heartbeat(live, { capability_coverage: 1, btc_tip: 1001 }, 1000);
    assert.strictEqual(capabilityReadHeld(live, 'price', 1001), true,
        'a heartbeat tip at the anchor holds it until coverage reaches it');
    heartbeat(live, { capability_coverage: 1 }, 1001);
    assert.strictEqual(capabilityReadHeld(live, 'price', 1001), false,
        'a heartbeat without a tip keeps the last one, and coverage at the anchor releases it');
}

function neverHoldsAboveTheHubTip() {
    const covered = makeSync({ coverage: ANCHOR - 1 });
    assert.strictEqual(capabilityReadHeld(covered, 'attestation', JUNK_ANCHOR), false);
    assert.strictEqual(capabilityReadHeld(covered, 'price', BTC_TIP + 1), false);
    const absent = makeSync();
    assert.strictEqual(capabilityReadHeld(absent, 'attestation', JUNK_ANCHOR), false);
    assert.strictEqual(capabilityReadHeld(absent, 'attestation', BTC_TIP + 1), false);
    const blind = makeSync({ tip: null });
    assert.strictEqual(capabilityReadHeld(blind, 'attestation', ANCHOR), false,
        'with no hub tip nothing holds, whatever the table heights show');
    for (const tip of [-1, 1.5, '300', 2 ** 60]) {
        const bad = makeSync({ tip: tip });
        assert.strictEqual(capabilityReadHeld(bad, 'attestation', ANCHOR), false, String(tip));
    }
}

function nonAdvertisingHubNeverHolds() {
    assert.strictEqual(capabilityReadHeld(makeSync({ advertise: false }), 'attestation', ANCHOR), false);
    const old = makeSync({ advertise: false, coverage: ANCHOR - 1 });
    assert.strictEqual(capabilityReadHeld(old, 'attestation', ANCHOR), false);
    const moved = makeSync({ coverage: ANCHOR - 1 });
    moved.adoptReadyFrame({}, { type: 'ready', hub_instance_id: 'hub-a', max_ids: {}, btc_tip: BTC_TIP });
    assert.strictEqual(capabilityReadHeld(moved, 'attestation', ANCHOR), false,
        'a ready frame without the flag withdraws it');
    for (const flag of [true, '1', 2]) {
        const loose = makeSync({ coverage: ANCHOR - 1 });
        loose.adoptReadyFrame({}, { type: 'ready', hub_instance_id: 'hub-a', capability_coverage: flag,
            btc_tip: BTC_TIP });
        assert.strictEqual(capabilityReadHeld(loose, 'attestation', ANCHOR), false, String(flag));
    }
}

// A withdrawal must reach a connected indexer whatever latch holds the heights gate shut.
function heartbeatWithoutFlagReleases() {
    for (const latch of [null, '_applyFailureSeen', '_schemaMismatchSeen', 'undrained']) {
        const sync = makeSync({ coverage: ANCHOR - 1 });
        heartbeat(sync, { capability_coverage: 1, btc_tip: BTC_TIP }, ANCHOR - 1);
        assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR), true, String(latch));
        if (latch === 'undrained') sync._bootstrapDrained = false;
        else if (latch !== null) sync[latch] = true;
        heartbeat(sync, { btc_tip: BTC_TIP }, ANCHOR - 1);
        assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR), false, String(latch));
        heartbeat(sync, { capability_coverage: 1, btc_tip: BTC_TIP }, ANCHOR - 1);
        assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR), true,
            'a later heartbeat with the flag advertises again: ' + latch);
    }
}

function neverHoldsOffMirrorOrOnUnparsedAnchor() {
    const off = makeSync({ coverage: ANCHOR - 1 });
    off.enabled = false;
    assert.strictEqual(capabilityReadHeld(off, 'attestation', ANCHOR), false);
    assert.strictEqual(capabilityReadHeld(null, 'attestation', ANCHOR), false);
    const sync = makeSync();
    for (const anchor of ['junk', '', -1, 1.5, null, undefined]) {
        assert.strictEqual(capabilityReadHeld(sync, 'attestation', anchor), false, String(anchor));
    }
}

async function failsClosedThenJudges() {
    const sync = makeSync({ coverage: ANCHOR - 1 });
    const indexer = makeIndexer(sync);
    const { db, mirror } = makeDb(indexer, []);

    assert.strictEqual(await indexer.deferOnSnapshotSync(DOGE_BLOCK, 1700000000), false);
    let thrown = null;
    try { await inBlock(() => db.getCapabilitySnapshotWeights('attestation', ANCHOR)); }
    catch (e) { thrown = e; }
    assert.ok(thrown, 'a read the hub has not covered must not return a stake-0 set');
    assert.strictEqual(thrown.code, CAPABILITY_PROOF_DEFERRED);
    assert.strictEqual(mirror.doQueryStrict.callCount, 0);
    assert.deepStrictEqual(indexer.capabilityProofHeldRead,
        { block: DOGE_BLOCK, capability: 'attestation', snapshotBlock: ANCHOR });

    indexer.capabilityProofBarrierSkipped = false;
    assert.strictEqual(await indexer.deferOnSnapshotSync(DOGE_BLOCK, 1700000000), true);
    assert.strictEqual(indexer.stallReason, 'capability_proof_unavailable');

    sync.noteHeights(coverageHeights(ANCHOR));
    assert.strictEqual(await indexer.deferOnSnapshotSync(DOGE_BLOCK, 1700000000), false);
    const rows = await inBlock(() => db.getCapabilitySnapshotWeights('attestation', ANCHOR));
    assert.deepStrictEqual(rows, [], 'an empty covered snapshot is a legitimate answer');
    assert.strictEqual(mirror.doQueryStrict.callCount, 1);
}

async function junkAnchorReadRuns() {
    for (const coverage of [ANCHOR - 1, undefined]) {
        const indexer = makeIndexer(makeSync({ coverage: coverage }));
        const { db, mirror } = makeDb(indexer, []);
        assert.strictEqual(await indexer.deferOnSnapshotSync(DOGE_BLOCK, 1700000000), false);
        const rows = await inBlock(() => db.getCapabilitySnapshotWeights('attestation', JUNK_ANCHOR));
        assert.deepStrictEqual(rows, []);
        assert.strictEqual(mirror.doQueryStrict.callCount, 1, 'a junk anchor takes the verdict path');
        assert.strictEqual(indexer.capabilityProofHeldRead, null);
    }
}

async function releasesWhenCoverageAdvances() {
    const sync = makeSync({ coverage: ANCHOR - 1 });
    const indexer = makeIndexer(sync);
    indexer.priceSyncTimeoutMs = 2000;
    indexer.capabilityProofHeldRead = { block: DOGE_BLOCK, capability: 'price', snapshotBlock: ANCHOR };
    setTimeout(() => sync.noteHeights(coverageHeights(ANCHOR + 5)), 100);
    const started = Date.now();
    assert.strictEqual(await indexer.deferOnSnapshotSync(DOGE_BLOCK, 1700000000), false);
    const waited = Date.now() - started;
    assert.ok(waited >= 90 && waited < 1500, 'the retry waits for coverage, then runs: ' + waited);
}

async function releasesWhenAHeartbeatWithdraws() {
    const sync = makeSync({ coverage: ANCHOR - 1 });
    const indexer = makeIndexer(sync);
    indexer.priceSyncTimeoutMs = 2000;
    indexer.capabilityProofHeldRead = { block: DOGE_BLOCK, capability: 'attestation', snapshotBlock: ANCHOR };
    setTimeout(() => heartbeat(sync, { btc_tip: BTC_TIP }, ANCHOR - 1), 100);
    const started = Date.now();
    assert.strictEqual(await indexer.deferOnSnapshotSync(DOGE_BLOCK, 1700000000), false);
    const waited = Date.now() - started;
    assert.ok(waited >= 90 && waited < 1500, 'the retry waits for the withdrawal, then runs: ' + waited);
}

describe('capability coverage watermark @regression @tier1', function () {
    it('holds an attestation or price read above the published coverage only', holdsAboveCoverageOnly);
    it('holds on an absent coverage entry from an advertising hub', holdsOnAbsentEntryFromAdvertisingHub);
    it('holds an anchor at the hub BTC tip, above every table height', holdsAnAnchorAtTheHubTip);
    it('never holds an anchor above the hub BTC tip', neverHoldsAboveTheHubTip);
    it('never holds against a hub that does not advertise coverage', nonAdvertisingHubNeverHolds);
    it('releases the hold on a heartbeat without the flag, behind any heights latch', heartbeatWithoutFlagReleases);
    it('never holds on a disabled mirror or an unparsed anchor', neverHoldsOffMirrorOrOnUnparsedAnchor);
    it('fails the read closed above coverage, waits, then judges once coverage arrives', failsClosedThenJudges);
    it('runs a junk-anchor read on the verdict path', junkAnchorReadRuns);
    it('releases a waiting retry when coverage advances', releasesWhenCoverageAdvances);
    it('releases a waiting retry when a heartbeat withdraws the flag', releasesWhenAHeartbeatWithdraws);
});

// Fake Date and a stubbed error log for the bound tests, set per test.
const bound = { clock: null, alarm: null };

async function lapsesAtTheBoundWithOneAlarm() {
    assert.ok(Number.isSafeInteger(COVERAGE_HOLD_MAX_MS) && COVERAGE_HOLD_MAX_MS > 0);
    const sync = makeSync({ coverage: ANCHOR - 1, network: 'mainnet' });
    const indexer = makeIndexer(sync);
    const { db, mirror } = makeDb(indexer, []);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true);
    bound.clock.tick(COVERAGE_HOLD_MAX_MS - 1);
    assert.strictEqual(capabilityReadHeld(sync, 'price', ANCHOR, DOGE_BLOCK), true, 'still inside the bound');
    bound.clock.tick(1);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), false,
        'the bound lapses the hold');
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), false);
    assert.strictEqual(bound.alarm.callCount, 1, 'one alarm per lapse');
    assert.match(String(bound.alarm.firstCall.args[0]), /capability coverage hold/);
    indexer.capabilityProofHeldRead = { block: DOGE_BLOCK, capability: 'attestation', snapshotBlock: ANCHOR };
    assert.strictEqual(await indexer.deferOnSnapshotSync(DOGE_BLOCK, 1700000000), false);
    await inBlock(() => db.getCapabilitySnapshotWeights('attestation', ANCHOR));
    assert.strictEqual(mirror.doQueryStrict.callCount, 1, 'the read and the barrier agree after a lapse');
    sync._capabilityProofOverflow = true;
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true,
        'a checkpoint proof hold is never bounded');
}

function holdsNothingUntilCoverageReachesTheLapsedAnchor() {
    const sync = makeSync({ coverage: ANCHOR - 1, network: 'mainnet' });
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true);
    bound.clock.tick(COVERAGE_HOLD_MAX_MS);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), false);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR + 1, DOGE_BLOCK), false,
        'a stuck hub costs one bound');
    sync.adoptReadyFrame({}, { type: 'ready', hub_instance_id: 'hub-a', capability_coverage: 1,
        btc_tip: BTC_TIP });
    sync.noteHeights(coverageHeights(ANCHOR - 1));
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR + 1, DOGE_BLOCK), false,
        'a reconnect does not re-arm');
    sync.noteHeights(coverageHeights(ANCHOR));
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR + 1, DOGE_BLOCK), true,
        'coverage at the anchor re-arms');
    bound.clock.tick(COVERAGE_HOLD_MAX_MS - 1);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR + 1, DOGE_BLOCK), true,
        'with a fresh clock');
    assert.strictEqual(bound.alarm.callCount, 1);
}

function restartsTheClockOnlyAfterAWithdrawal() {
    const sync = makeSync({ coverage: ANCHOR - 1, network: 'mainnet' });
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true);
    bound.clock.tick(COVERAGE_HOLD_MAX_MS - 10);
    assert.strictEqual(capabilityReadHeld(sync, 'price', ANCHOR + 5, DOGE_BLOCK), true);
    bound.clock.tick(10);
    assert.strictEqual(capabilityReadHeld(sync, 'price', ANCHOR + 5, DOGE_BLOCK), false,
        'a second anchor shares the clock');
    const again = makeSync({ coverage: ANCHOR - 1, network: 'mainnet' });
    assert.strictEqual(capabilityReadHeld(again, 'attestation', ANCHOR, DOGE_BLOCK), true);
    bound.clock.tick(COVERAGE_HOLD_MAX_MS - 1);
    heartbeat(again, { btc_tip: BTC_TIP }, ANCHOR - 1);
    assert.strictEqual(capabilityReadHeld(again, 'attestation', ANCHOR, DOGE_BLOCK), false);
    heartbeat(again, { capability_coverage: 1, btc_tip: BTC_TIP }, ANCHOR - 1);
    bound.clock.tick(1);
    assert.strictEqual(capabilityReadHeld(again, 'attestation', ANCHOR, DOGE_BLOCK), true,
        'a new advertisement, a new clock');
}

// A reconnect or a hub restart can drop published coverage after a stall ended; the next
// short read must start a fresh clock, not inherit the ended stall's.
function reconnect(sync) {
    sync.resetOnSocketClose();
    sync.adoptReadyFrame({}, { type: 'ready', hub_instance_id: 'hub-a', max_ids: {}, capability_coverage: 1,
        btc_tip: BTC_TIP });
}

function endsTheClockWhenCoverageReachesTheAnchor() {
    const sync = makeSync({ coverage: ANCHOR - 1, network: 'mainnet' });
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true);
    sync.noteHeights(coverageHeights(ANCHOR));
    bound.clock.tick(COVERAGE_HOLD_MAX_MS + 1);
    reconnect(sync);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true,
        'coverage that reached the anchor ended that stall, so a later regression holds afresh');
    assert.strictEqual(bound.alarm.callCount, 0);
    bound.clock.tick(COVERAGE_HOLD_MAX_MS);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), false);
    assert.strictEqual(bound.alarm.callCount, 1);
    sync.noteHeights(coverageHeights(ANCHOR));
    reconnect(sync);
    assert.strictEqual(capabilityReadHeld(sync, 'attestation', ANCHOR, DOGE_BLOCK), true,
        'coverage at the lapsed anchor ends the lapse even with no read in between');
    assert.strictEqual(bound.alarm.callCount, 1);
}

describe('capability coverage hold bound @regression @tier1', function () {
    beforeEach(function () {
        bound.clock = sinon.useFakeTimers({ now: 1700000000000, toFake: ['Date'] });
        bound.alarm = sinon.stub(getLogger(), 'error');
    });
    afterEach(function () { sinon.restore(); bound.clock.restore(); });

    it('lapses a hold at the bound with one loud alarm and runs the read', lapsesAtTheBoundWithOneAlarm);
    it('holds nothing more until coverage reaches the lapsed anchor', holdsNothingUntilCoverageReachesTheLapsedAnchor);
    it('restarts the clock after a withdrawal, never per read in one stall', restartsTheClockOnlyAfterAWithdrawal);
    it('ends the clock and the lapse once coverage reaches the anchor', endsTheClockWhenCoverageReachesTheAnchor);
});
