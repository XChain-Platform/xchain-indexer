'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const assert = require('assert');
const sinon = require('sinon');
const HubDbSync = require('../../../../src/hub/hub_db_sync.js');
const { REPAGE_PER_CONNECTION_TABLES } = require(
    '../../../../src/hub/hub_db_sync/mirror_tables.js');

function makeSync(rows){
    const doQuery = sinon.stub().resolves(rows || []);
    const sync = new HubDbSync({ doQuery }, {
        hubUrl: 'http://hub.test', network: 'regtest', coin: 'DOGE'
    });
    return { sync, doQuery };
}

describe('HubDbSync anchored archive root mirror @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('admits only anchored batch states', async function () {
        const { sync } = makeSync();
        for(const status of ['proposed', 'signed', 'abandoned'])
            assert.strictEqual(await sync.anchoredRootRowAllowed(
                'anchor_root_batches', { status }), false);
        assert.strictEqual(await sync.anchoredRootRowAllowed(
            'anchor_root_batches', { status: 'anchored' }), true);
    });

    it('admits a leaf only after its anchored batch is local', async function () {
        const row = { network: 'regtest', row_root: 'aa'.repeat(32) };
        const absent = makeSync([]);
        assert.strictEqual(await absent.sync.anchoredRootRowAllowed(
            'anchor_root_rows', row), false);
        const present = makeSync([{ row_root: row.row_root }]);
        assert.strictEqual(await present.sync.anchoredRootRowAllowed(
            'anchor_root_rows', row), true);
        assert.match(present.doQuery.firstCall.args[0], /status = 'anchored'/);
    });

    it('owes leaf rows a re-page when an anchored batch lands', async function () {
        assert(REPAGE_PER_CONNECTION_TABLES.includes('anchor_root_batches'));
        const { sync } = makeSync();
        await sync.noteAnchoredRootBatch('anchor_root_batches', { status: 'anchored' });
        assert.deepStrictEqual(sync.repageOwedTables(), ['anchor_root_rows']);
        await sync.noteAnchoredRootBatch('anchor_root_batches', { status: 'signed' });
        assert.deepStrictEqual(sync.repageOwedTables(), ['anchor_root_rows']);
    });
});
