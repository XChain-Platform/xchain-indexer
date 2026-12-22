'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

// The anchored row store tables are optional mirror tables at an unchanged hub schema
// version. Strict schema equality would stall every indexer against every hub on the
// other release during a rolling upgrade, so instead this client drains them only on a
// connection whose ready frame lists them, and certifies every other table against a hub
// that lists nothing (one built before them) or answers 404 for their pages.

const assert = require('assert');
const sinon = require('sinon');
const HubDbSync = require('../../../../../src/hub/hub_db_sync.js');
const { HUB_SCHEMA_VERSION } = require('../../../../../src/hub/hub_schema_version');
const { MIRRORED_TABLES, OPTIONAL_MIRROR_TABLES, ROOT_ARCHIVE_TABLES } =
    require('../../../../../src/hub/hub_db_sync/mirror_tables.js');
const merkle = require('../../../../../src/consensus/merkle.js');

const BODY = { network: 'regtest', matches: [{ match_id: 'm-0' }, { match_id: 'm-1' }] };
const ROOT = merkle.archiveRowRoot(BODY);
const MARK = 1700000500;
const REQUIRED_TABLES = MIRRORED_TABLES.filter(t => !ROOT_ARCHIVE_TABLES.includes(t));

function readyFrame(extra) {
    return Object.assign({ type: 'ready', max_ids: {}, hub_instance_id: 'de305d54-75b4-431b-adb2-eb6b9e546014',
        caught_up: true, watermark: MARK, heights: {} }, extra || {});
}

// A local mirror holding the two root tables in memory, enough for the real applyRow
// (admission read, column filter, upsert) to land rows.
function rootMirrorDb() {
    const tables = { anchor_root_batches: [], anchor_root_rows: [] };
    const doQuery = sinon.stub().callsFake(async (sql, args) => {
        const text = String(sql);
        if (/^SELECT [^;]* FROM anchor_root_batches/.test(text))
            return tables.anchor_root_batches.filter(b => b.network === args[0] && b.row_root === args[1] &&
                b.status === 'anchored');
        const insert = text.match(/^INSERT (?:IGNORE )?INTO (anchor_root_batches|anchor_root_rows) \(([^)]*)\)/);
        if (insert) {
            const cols = insert[2].split(',').map(c => c.trim().replace(/`/g, ''));
            const row = {};
            cols.forEach((c, i) => { row[c] = args[i]; });
            tables[insert[1]].push(row);
            return { affectedRows: 1 };
        }
        return [];
    });
    return { tables, hubDb: { doQuery } };
}

const COLUMNS = {
    anchor_root_batches: ['id', 'network', 'row_root', 'author', 'batch_seq', 'row_count', 'match_count',
        'body_json', 'status', 'anchor_txid', 'doge_block'],
    anchor_root_rows: ['id', 'network', 'row_root', 'leaf_index', 'kind', 'row_key', 'row_json', 'leaf_hash'],
};

// Real drains for the root tables, a settled mark (its owed re-page included) for every
// other table, so the test measures what joins the drain set and the stream gate rather
// than each table's barriers.
function makeSync(hubDb) {
    const sync = new HubDbSync(hubDb || { doQuery: sinon.stub().resolves([{ max_id: null }]) },
        { hubUrl: 'http://hub.test', network: 'regtest', pollInterval: 50 });
    sinon.stub(sync, 'localColumns').callsFake(async table => new Set(COLUMNS[table] || ['id']));
    sinon.stub(sync, 'mirrorNetworkScope').resolves(null);
    const production = sync.bootstrapTable.bind(sync);
    const drained = [];
    sinon.stub(sync, 'bootstrapTable').callsFake(async table => {
        drained.push(table);
        if (ROOT_ARCHIVE_TABLES.includes(table)) return production(table);
        if (sync._repageOwed instanceof Map) sync._repageOwed.delete(table);
        return MARK;
    });
    sync.drained = drained;
    return sync;
}

function snapshotPage(table, rows) {
    return { table, rows, count: rows.length, watermark: MARK, heights: {}, schema_version: HUB_SCHEMA_VERSION };
}

function notFound() {
    const err = new Error('HTTP 404');
    err.statusCode = 404;
    return err;
}

describe('HubDbSync optional root tables against a hub that does not offer them @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('asks for no root page and certifies every other table when the ready frame lists none', async function () {
        const sync = makeSync();
        const httpGet = sinon.stub(sync, 'httpGet').rejects(notFound());
        sync.adoptReadyFrame(null, readyFrame());
        await sync.bootstrapAll();
        assert.deepStrictEqual(sync.drained.slice().sort(), REQUIRED_TABLES.slice().sort());
        assert.strictEqual(httpGet.callCount, 0);
        assert.strictEqual(sync._bootstrapDrained, true, 'the stream gate opens on the required tables');
        assert.strictEqual(sync.streamWatermark, MARK);
    });

    it('withdraws the root tables on a 404 page and still certifies the rest', async function () {
        const sync = makeSync();
        sync.running = true;            // a stopped client abandons a failed page instead
        const httpGet = sinon.stub(sync, 'httpGet').rejects(notFound());
        sync.adoptReadyFrame(null, readyFrame({ optional_tables: OPTIONAL_MIRROR_TABLES.slice() }));
        await sync.bootstrapAll();
        sync.stop();
        assert.strictEqual(httpGet.callCount, 1, 'one 404 withdraws both root tables');
        assert.match(httpGet.firstCall.args[0], /^\/hub-db\/snapshot\/anchor_root_batches\?/);
        assert.deepStrictEqual(sync.drained.filter(t => ROOT_ARCHIVE_TABLES.includes(t)), ['anchor_root_batches']);
        assert.strictEqual(sync._bootstrapDrained, true);
        assert.strictEqual(sync.mirrorTableActive('anchor_root_rows'), false);
    });

    it('never holds the gate on a re-page debt an unoffered root table carries', function () {
        const sync = makeSync();
        sync.adoptReadyFrame(null, readyFrame());
        sync.forgetPositionsForResync();
        const owed = sync.repageOwedTables();
        assert.ok(owed.includes('price_snapshots'));
        for (const table of ROOT_ARCHIVE_TABLES) assert.ok(!owed.includes(table), table + ' is not owed');
    });

    it('drains them again once a later ready frame offers them', function () {
        const sync = makeSync();
        sync.adoptReadyFrame(null, readyFrame());
        assert.strictEqual(sync.mirrorTableActive('anchor_root_batches'), false);
        sync.adoptReadyFrame(null, readyFrame({ optional_tables: ['anchor_root_batches', 'anchor_root_rows', 'other'] }));
        assert.strictEqual(sync.mirrorTableActive('anchor_root_batches'), true);
        assert.strictEqual(sync.mirrorTableActive('anchor_root_rows'), true);
        assert.strictEqual(sync.mirrorTableActive('price_snapshots'), true);
    });
});

describe('HubDbSync optional root tables against a hub that offers them @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('fills both tables from the snapshot pages, batch before leaves, and joins them to the gate', async function () {
        const { tables, hubDb } = rootMirrorDb();
        const sync = makeSync(hubDb);
        const batch = { id: 4, network: 'regtest', row_root: ROOT, author: 'a'.repeat(64), batch_seq: 9,
            row_count: 2, match_count: 2, body_json: JSON.stringify(BODY), status: 'anchored',
            anchor_txid: 'b'.repeat(64), doge_block: 500 };
        const leaves = [0, 1].map(i => ({ id: 10 + i, network: 'regtest', row_root: ROOT, leaf_index: i,
            kind: 'matches', row_key: '["m-' + i + '"]', row_json: JSON.stringify(BODY.matches[i]),
            leaf_hash: merkle.toHex(merkle.archiveRowLeaves(BODY)[i]) }));
        sinon.stub(sync, 'httpGet').callsFake(async path => {
            if (path.startsWith('/hub-db/snapshot/anchor_root_batches?')) return snapshotPage('anchor_root_batches', [batch]);
            if (path.startsWith('/hub-db/snapshot/anchor_root_rows?')) return snapshotPage('anchor_root_rows', leaves);
            throw notFound();
        });
        sync.adoptReadyFrame(null, readyFrame({ optional_tables: ['anchor_root_batches', 'anchor_root_rows'],
            max_ids: { anchor_root_batches: 4, anchor_root_rows: 11 } }));
        await sync.bootstrapAll();
        assert.deepStrictEqual(sync.drained.filter(t => ROOT_ARCHIVE_TABLES.includes(t)), ROOT_ARCHIVE_TABLES);
        assert.strictEqual(sync._bootstrapDrained, true);
        assert.deepStrictEqual(tables.anchor_root_batches.map(b => [b.row_root, b.status]), [[ROOT, 'anchored']]);
        assert.deepStrictEqual(tables.anchor_root_rows.map(r => r.leaf_index), [0, 1]);
        assert.ok(tables.anchor_root_rows.every(r => !('id' in r)), 'the wire id never lands as a local id');
    });

    it('holds the gate while an offered root table cannot drain', async function () {
        const sync = makeSync();
        sync.running = true;
        const failure = new Error('HTTP 400');
        failure.statusCode = 400;
        sinon.stub(sync, 'httpGet').rejects(failure);
        sync.adoptReadyFrame(null, readyFrame({ optional_tables: ['anchor_root_batches', 'anchor_root_rows'] }));
        await sync.bootstrapAll();
        assert.strictEqual(sync._bootstrapDrained, false);
        sync.stop();
    });
});
