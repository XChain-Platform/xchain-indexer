// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const createHubSelector = require('../../../../src/hub/hub_db_sync/hub_selector.js');
const HubDbSync = require('../../../../src/hub/hub_db_sync.js');

describe('hub selector mirror failover', function () {
    it('uses configured seeds when no mirror URL is set', function () {
        let selector = createHubSelector('testnet', {
            hubSeedUrls: 'http://seed-a.test:10002,http://seed-b.test:10002',
            hubApiUrl: '', randomInt: (max) => max - 1
        });

        assert.deepStrictEqual(selector.status().candidates,
            ['http://seed-a.test:10002', 'http://seed-b.test:10002']);
        assert.strictEqual(selector.status().pinned, false);
    });

    it('keeps a lone mirror URL pinned', function () {
        let selector = createHubSelector('testnet', {
            hubSeedUrls: '', hubApiUrl: 'http://mirror.test:10002'
        });

        assert.deepStrictEqual(selector.status().candidates, ['http://mirror.test:10002']);
        assert.strictEqual(selector.status().pinned, true);
    });

    it('keeps a healthy mirror ahead of configured seeds', function () {
        let selector = createHubSelector('testnet', {
            hubSeedUrls: 'http://seed-a.test:10002,http://seed-b.test:10002',
            hubApiUrl: 'http://mirror.test:10002', randomInt: (max) => max - 1
        });
        let sync = new HubDbSync({ doQuery: async () => [] }, { selector });

        sync.captureConnectionAddress();

        assert.strictEqual(sync.selector, selector);
        assert.strictEqual(sync.hubUrl, 'http://mirror.test:10002');
        assert.deepStrictEqual(selector.status().candidates, [
            'http://mirror.test:10002', 'http://seed-a.test:10002', 'http://seed-b.test:10002'
        ]);
    });

    it('fails over from an unhealthy mirror to a configured seed', function () {
        let selector = createHubSelector('testnet', {
            hubSeedUrls: 'http://seed-a.test:10002,http://seed-b.test:10002',
            hubApiUrl: 'http://mirror.test:10002', randomInt: (max) => max - 1
        });
        let sync = new HubDbSync({ doQuery: async () => [] }, {
            selector, failoverReconnectAttempts: 1, failoverMinDwellMs: 0
        });

        assert.strictEqual(sync.noteConnectFailure(), true);
        sync.captureConnectionAddress();

        assert.strictEqual(selector.current(), 'http://seed-a.test:10002');
        assert.strictEqual(sync.hubUrl, 'http://seed-a.test:10002');
    });
});
