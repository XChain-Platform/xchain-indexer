'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const assert = require('assert');
const sinon = require('sinon');
const HubDbSync = require('../../../../src/hub/hub_db_sync.js');
const { REPAGE_PER_CONNECTION_TABLES, AUTO_INCREMENT_ID_TABLES, ROOT_ARCHIVE_TABLES,
        MIRRORED_TABLES } = require('../../../../src/hub/hub_db_sync/mirror_tables.js');
const fs = require('fs');
const path = require('path');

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

    it('keeps both tables out of the mirror set until the hub serves them', function () {
        for(const table of ROOT_ARCHIVE_TABLES){
            assert(!MIRRORED_TABLES.includes(table));
            assert(!AUTO_INCREMENT_ID_TABLES.includes(table));
            assert(!REPAGE_PER_CONNECTION_TABLES.includes(table));
        }
        const lifecycle = fs.readFileSync(path.join(__dirname,
            '../../../../src/hub/hub_db_sync/lifecycle.js'), 'utf8');
        assert(!/ROOT_ARCHIVE_TABLES/.test(lifecycle));
    });

    it('declares both tables with the hub row store columns and keys', function () {
        const sql = name => fs.readFileSync(path.join(__dirname,
            '../../../../src/sql', name), 'utf8');
        const batches = sql('anchor_root_batches.sql');
        const rows = sql('anchor_root_rows.sql');
        assert(!/\bid\b/.test(batches) && !/\bid\b/.test(rows));
        assert.match(batches, /PRIMARY KEY \(network, row_root\)/);
        assert.match(batches, /author\s+CHAR\(64\)\s+CHARACTER SET ascii COLLATE ascii_bin NOT NULL/);
        assert.match(batches, /KEY idx_anchor_root_status \(network, status, updated_at\)/);
        assert.match(batches, /KEY idx_anchor_root_author_batch \(network, author, batch_seq\)/);
        assert.match(rows, /PRIMARY KEY \(network, row_root, leaf_index\)/);
        assert.match(rows, /row_key\s+VARCHAR\(512\)/);
        assert(!/FOREIGN KEY/.test(rows), 'the mirror enforces batch-first admission in code');
        assert.match(rows, /KEY idx_anchor_root_row_key \(network, kind, row_key\)/);
    });
});
