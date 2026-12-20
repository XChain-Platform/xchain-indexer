'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const assert = require('assert');
const sinon = require('sinon');
const HubDbSync = require('../../../../../src/hub/hub_db_sync.js');
const { HUB_SCHEMA_VERSION } = require('../../../../../src/hub/hub_schema_version');
const { REPAGE_PER_CONNECTION_TABLES, AUTO_INCREMENT_ID_TABLES, ROOT_ARCHIVE_TABLES,
        MIRRORED_TABLES, snapshotPageLimit } = require('../../../../../src/hub/hub_db_sync/mirror_tables.js');
const { mirrorUpsertSql } = require('../../../../../src/hub/hub_db_sync/row_upserts.js');
const merkle = require('../../../../../src/consensus/merkle.js');
const fs = require('fs');
const path = require('path');

// An anchored batch of `count` match rows and its leaves, as the hub row store builds them.
function archiveOf(count){
    const body = { network: 'regtest', matches: Array.from({ length: count }, (_, i) => ({ match_id: 'm' + i })) };
    const rowRoot = merkle.archiveRowRoot(body);
    const leaves = merkle.archiveRowLeaves(body);
    const batch = { network: 'regtest', row_root: rowRoot, row_count: count, match_count: count,
        body_json: JSON.stringify(body), status: 'anchored' };
    const rows = body.matches.map((match, i) => ({ network: 'regtest', row_root: rowRoot, leaf_index: i,
        kind: 'matches', row_key: '["m' + i + '"]', row_json: JSON.stringify(match), leaf_hash: merkle.toHex(leaves[i]) }));
    return { batch, rows };
}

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
        const { batch } = archiveOf(1);
        const { sync } = makeSync();
        for(const status of ['proposed', 'signed', 'abandoned'])
            assert.strictEqual(await sync.anchoredRootRowAllowed(
                'anchor_root_batches', Object.assign({}, batch, { status })), false);
        assert.strictEqual(await sync.anchoredRootRowAllowed(
            'anchor_root_batches', batch), true);
    });

    it('admits a leaf only after its anchored batch is local', async function () {
        const { batch, rows } = archiveOf(1);
        const absent = makeSync([]);
        assert.strictEqual(await absent.sync.anchoredRootRowAllowed(
            'anchor_root_rows', rows[0]), false);
        const present = makeSync([batch]);
        assert.strictEqual(await present.sync.anchoredRootRowAllowed(
            'anchor_root_rows', rows[0]), true);
        assert.match(present.doQuery.firstCall.args[0], /status = 'anchored'/);
    });

    it('reads one anchored batch once, however many of its leaves arrive', async function () {
        const { batch, rows } = archiveOf(50);
        const { sync, doQuery } = makeSync([batch]);
        for(const row of rows)
            assert.strictEqual(await sync.anchoredRootRowAllowed('anchor_root_rows', row), true);
        assert.strictEqual(doQuery.callCount, 1);
    });

    it('drains both tables id-paged, batches before leaves, with no per-connection re-page', function () {
        for(const table of ROOT_ARCHIVE_TABLES){
            assert(MIRRORED_TABLES.includes(table), table + ' is mirrored');
            assert(AUTO_INCREMENT_ID_TABLES.includes(table), table + ' takes a local surrogate id');
            assert(!REPAGE_PER_CONNECTION_TABLES.includes(table),
                'the hub issues ids at anchoring, so a since_id cursor never passes a later anchoring');
        }
        assert.deepStrictEqual(ROOT_ARCHIVE_TABLES, ['anchor_root_batches', 'anchor_root_rows']);
        const lifecycle = fs.readFileSync(path.join(__dirname,
            '../../../../../src/hub/hub_db_sync/lifecycle.js'), 'utf8');
        assert.match(lifecycle, /HUB_STATE_TABLES,\s+ROOT_ARCHIVE_TABLES,/);
    });

    it('pages batches ten at a time because each row carries a whole archive body', function () {
        assert.strictEqual(snapshotPageLimit('anchor_root_batches', 10000), 10);
        assert.strictEqual(snapshotPageLimit('anchor_root_rows', 10000), 10000);
        assert.strictEqual(snapshotPageLimit('toString', 10000), 10000);
    });

    it('asks for batch pages of ten and treats a full page of ten as more to come', async function () {
        const doQuery = sinon.stub().resolves([{ max_id: null }]);
        const sync = new HubDbSync({ doQuery }, { hubUrl: 'http://hub.test', pollInterval: 50 });
        sinon.stub(sync, 'applyRow').resolves();
        sinon.stub(sync, 'releaseSnapshotWaiters').resolves();
        const page = (from, n) => Array.from({ length: n }, (_, i) => ({ id: from + i, status: 'anchored' }));
        const httpGet = sinon.stub(sync, 'httpGet');
        httpGet.onCall(0).resolves({ schema_version: HUB_SCHEMA_VERSION, rows: page(1, 10), watermark: 5 });
        httpGet.onCall(1).resolves({ schema_version: HUB_SCHEMA_VERSION, rows: page(11, 3), watermark: 6 });
        assert.strictEqual(await sync.bootstrapTable('anchor_root_batches'), 6);
        assert.strictEqual(httpGet.callCount, 2);
        assert.match(httpGet.firstCall.args[0], /since_id=0&limit=10$/);
        assert.match(httpGet.secondCall.args[0], /since_id=10&limit=10$/);
        assert.strictEqual(sync.applyRow.callCount, 13);
    });

    it('takes a later txid or DOGE block onto a held batch and never clears one', function () {
        const cols = ['network', 'row_root', 'status', 'anchor_txid', 'doge_block'];
        const sql = mirrorUpsertSql('anchor_root_batches', cols, '?, ?, ?, ?, ?');
        assert.match(sql, /^INSERT INTO anchor_root_batches /);
        assert.match(sql, /`anchor_txid` = COALESCE\(VALUES\(`anchor_txid`\), `anchor_txid`\)/);
        assert.match(sql, /`doge_block` = COALESCE\(VALUES\(`doge_block`\), `doge_block`\)/);
        assert.match(mirrorUpsertSql('anchor_root_rows', ['network', 'row_root'], '?, ?'), /^INSERT IGNORE INTO anchor_root_rows /);
    });

    it('declares both tables with the hub row store columns and keys', function () {
        const sql = name => fs.readFileSync(path.join(__dirname,
            '../../../../../src/sql', name), 'utf8');
        const batches = sql('anchor_root_batches.sql');
        const rows = sql('anchor_root_rows.sql');
        assert.match(batches, /^    id\s+BIGINT UNSIGNED\s+NOT NULL AUTO_INCREMENT,$/m);
        assert.match(rows, /^    id\s+BIGINT UNSIGNED\s+NOT NULL AUTO_INCREMENT,$/m);
        assert.match(batches, /UNIQUE KEY uq_anchor_root_batch_id \(id\)/);
        assert.match(rows, /UNIQUE KEY uq_anchor_root_row_id \(id\)/);
        assert.match(batches, /body_json\s+LONGTEXT\s+CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL/);
        assert.match(rows, /row_key\s+VARCHAR\(512\)\s+CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL/);
        assert.match(rows, /row_json\s+LONGTEXT\s+CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL/);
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
