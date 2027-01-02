// Copyright (c) 2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const HubDbSync = require('../../../../../src/hub/hub_db_sync.js');
const { consumerTargetHeight } = require('../../../../../src/consensus/gates/mirror_admission_margin_gate.js');

const families = [
    ['policy_snapshots', 'policyBootstrapped', sync => sync.policySyncSatisfied(1000, 1000000)],
    ['bridge_transfers', 'bridgeBootstrapped', sync => sync.bridgeSyncSatisfied(1000, 1000000)],
    ['list_snapshots', 'listShareBootstrapped', sync => sync.listShareSyncSatisfied(1000000)]
];

function syncWithQuery(doQuery = async () => []) {
    return new HubDbSync({ doQuery }, { coin: 'BTC', network: 'mainnet', hubUrl: 'enabled' });
}

describe('first mirror record coverage @regression @tier1', function () {
    for (const [table, bootstrapped, satisfied] of families) {
        it(table + ' requires coverage even when drained and empty', function () {
            const sync = syncWithQuery();
            sync[bootstrapped] = true;
            sync._bootstrapDrained = true;
            sync.listShareMirrorEmpty = true;
            assert.strictEqual(satisfied(sync), false);
            const target = consumerTargetHeight(table, 'BTC', 'mainnet', 1000000);
            sync.noteHeights({ [table]: { BTC: target - 1 } });
            assert.strictEqual(satisfied(sync), false);
            sync.noteHeights({ [table]: { BTC: target } });
            assert.strictEqual(satisfied(sync), true);
            sync._bootstrapDrained = false;
            assert.strictEqual(satisfied(sync), false);
        });
    }
});

describe('policy coverage and empty installation compatibility @regression @tier1', function () {
    it('reads native policy rows into the content watermark', async function () {
        const queries = [];
        const sync = syncWithQuery(async (sql, args) => {
            queries.push({ sql, args });
            if (sql.includes('information_schema')) return [{ TABLE_NAME: 'policy_snapshots' }];
            return [{ ts: 5000, foreign_ts: null }];
        });
        await sync.refreshPolicySyncTimestamp(true);
        assert.strictEqual(sync.policySyncTimestamp, 5000);
        assert.deepStrictEqual(queries[1].args, ['BTC']);
        assert.strictEqual(sync.policyCoveredTimestamp, null);
        assert.ok(!/WHERE.*origin_chain/.test(queries[1].sql));
    });

    it('keeps a newer native stamp from opening the legacy foreign content shortcut', async function () {
        const sync = syncWithQuery(async sql => {
            if (sql.includes('information_schema')) return [{ TABLE_NAME: 'policy_snapshots' }];
            return /WHERE.*origin_chain/.test(sql) ? [{ ts: 2000 }]
                : [{ ts: 10000, foreign_ts: 2000 }];
        });
        sync._bootstrapDrained = true;
        await sync.refreshPolicySyncTimestamp(true);
        assert.strictEqual(sync.policySyncSatisfied(5000), false);
        sync.streamWatermark = 5000 + sync.policyWatermarkGraceS;
        assert.strictEqual(sync.policySyncSatisfied(5000), true);
    });

    it('keeps a fresh installation and a schema missing the table closed', async function () {
        const sync = syncWithQuery();
        await sync.refreshPolicySyncTimestamp(true);
        await sync.refreshBridgeSyncTimestamp(true);
        await sync.refreshListShareSyncState(true);
        for (const [, , satisfied] of families) assert.strictEqual(satisfied(sync), false);
    });

    it('retains the legacy empty policy and transfer behavior without an admission height', function () {
        const sync = syncWithQuery();
        sync._bootstrapDrained = true;
        sync.policyBootstrapped = sync.bridgeBootstrapped = true;
        assert.strictEqual(sync.policySyncSatisfied(1000), true);
        assert.strictEqual(sync.bridgeSyncSatisfied(1000), true);
    });
});
