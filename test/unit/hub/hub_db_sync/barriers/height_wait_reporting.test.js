// Copyright (c) 2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const sinon = require('sinon');
const HubDbSync = require('../../../../../src/hub/hub_db_sync.js');
const { getLogger } = require('../../../../../src/observability/index.js');

function makeSync() {
    const sync = new HubDbSync({ doQuery: async () => [] },
        { hubUrl: 'enabled', coin: 'BTC', network: 'mainnet' });
    sync.running = true;
    sync.watermarkStallMs = 0;
    return sync;
}

describe('per-table height wait reporting @regression @tier1', function () {
    let clock, warn;
    beforeEach(function () {
        clock = sinon.useFakeTimers({ now: 1000, toFake: ['Date'] });
        warn = sinon.stub(getLogger(), 'warn');
    });
    afterEach(function () { sinon.restore(); });

    it('names a short table after fifteen minutes despite other table progress', function () {
        const sync = makeSync();
        sync.noteHeights({ policy_snapshots: { BTC: 0 }, bridge_transfers: { BTC: 1 } });
        assert.strictEqual(sync.heightSatisfied('policy_snapshots', 1000000), false);
        for (let minute = 1; minute <= 16; minute++) {
            clock.tick(60000);
            sync.noteHeights({ policy_snapshots: { BTC: 0 }, bridge_transfers: { BTC: minute + 1 } });
            sync.heightSatisfied('policy_snapshots', 1000000);
            sync.checkWatermarkStall(Date.now());
        }
        const status = sync.mirrorStatus();
        assert.strictEqual(status.heightWaits['policy_snapshots|BTC'].waitingMs, 960000);
        assert.strictEqual(status.heightsFrozenMs, 0);
        assert.strictEqual(warn.callCount, 1);
        assert.match(warn.firstCall.args[0], /policy_snapshots\|BTC at 0, needs \d+, waiting 900s/);
    });

    it('reports an absent initial height and clears the wait once covered', function () {
        const sync = makeSync();
        sync.heightSatisfied('policy_snapshots', 1000000);
        clock.tick(900001);
        sync.checkWatermarkStall(Date.now());
        assert.match(warn.firstCall.args[0], /policy_snapshots\|BTC at none/);
        const target = sync._heightShortfalls['policy_snapshots|BTC'];
        sync.noteHeights({ policy_snapshots: { BTC: target } });
        assert.deepStrictEqual(sync.mirrorStatus().heightWaits, {});
        sync.noteHeights({ policy_snapshots: { BTC: target - 1 } });
        sync.heightSatisfied('policy_snapshots', 1000000);
        assert.strictEqual(sync.mirrorStatus().heightWaits['policy_snapshots|BTC'].waitingMs, 0);
    });

    it('keeps partial progress and a lowered mark inside the same wait episode', function () {
        const sync = makeSync();
        sync.heightSatisfied('policy_snapshots', 1000000);
        clock.tick(600000);
        sync.noteHeights({ policy_snapshots: { BTC: 50 } });
        sync.heightSatisfied('policy_snapshots', 1000001);
        clock.tick(300001);
        sync.noteHeights({ policy_snapshots: { BTC: 1 } });
        sync.checkWatermarkStall(Date.now());
        assert.strictEqual(warn.callCount, 1);
        assert.strictEqual(sync.mirrorStatus().heightWaits['policy_snapshots|BTC'].waitingMs, 900001);
    });
});
