// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const HubDbSync = require('../../../../src/hub/hub_db_sync.js');
const { HUB_SCHEMA_VERSION } = require('../../../../src/hub/hub_schema_version');

const COLS = ['id', 'round_number', 'coin_pair', 'price', 'reference_block', 'block_timestamp', 'status'];

    // A HubDbSync over a fake local mirror that applies the REAL statements this module
    // emits. Unlike the bound suite (which stubs applyRow to model the upsert), this one
    // decodes `INSERT INTO price_snapshots ... VALUES (...), (...)` back into rows, so a
    // batched drain and a per-row drain are measured through the same door and can be
    // compared row for row.
    //
    // `batchOk` decides what the multi-row statement returns: the driver's OK object (the
    // statement ran) or doQuery's swallowed-error `[]` default (it did not).
    function makeSync(options, batchOk) {
        const rows  = [];                                  // the mirror, keyed naturally below
        const stmts = [];                                  // every INSERT this drain emitted
        const key   = (r) => String(r.round_number) + '/' + String(r.coin_pair);

        const upsert = (row) => {
            const i = rows.findIndex(r => key(r) === key(row));
            if (i === -1) { rows.push(Object.assign({}, row)); return; }
            // The ODKU body: finalized and disputed content move, skipped does not.
            if (String(row.status) === 'finalized' || String(row.status) === 'disputed')
                rows[i] = Object.assign({}, row);
        };

        const doQuery = sinon.stub().callsFake(async (sql, args) => {
            const m = /^INSERT INTO price_snapshots \(([^)]*)\) VALUES /.exec(sql);
            if (m) {
                const cols  = m[1].split(', ').map(c => c.replace(/`/g, ''));
                const count = args.length / cols.length;
                stmts.push({ sql: sql, rows: count });
                if (count > 1 && batchOk === false) return [];   // doQuery's swallowed-error default
                for (let i = 0; i < args.length; i += cols.length) {
                    const row = {};
                    cols.forEach((c, j) => { row[c] = args[i + j]; });
                    upsert(row);
                }
                return { affectedRows: count };
            }
            if (/^SELECT id, round_number, coin_pair FROM price_snapshots/.test(sql)) {
                return rows.filter(r => String(r.status) === 'finalized')
                           .map(r => ({ id: r.id, round_number: r.round_number, coin_pair: r.coin_pair }));
            }
            if (/^SELECT MAX\(reference_block\)/.test(sql)) {
                const fin = rows.filter(r => String(r.status) === 'finalized');
                return [{ h:  fin.length ? Math.max.apply(null, fin.map(r => Number(r.reference_block) || 0)) : null,
                          ts: fin.length ? Math.max.apply(null, fin.map(r => Number(r.block_timestamp) || 0)) : null }];
            }
            if (/^SELECT MAX\(id\)/.test(sql)) return [{ max_id: null }];
            return [];
        });

        const sync = new HubDbSync({ doQuery }, Object.assign({
            hubUrl: 'http://hub.test',
            network: 'testnet'
            // No getPriceMirrorHorizon: this is the FRESH-node shape the item is about,
            // where the bound has nothing to remove and every row must be applied.
        }, options || {}));
        sinon.stub(sync, 'localColumns').resolves(new Set(COLS));
        sinon.stub(sync, 'flushPendingPriceEvents').resolves(true);
        return { sync, rows, stmts, doQuery };
    }

function stubHub(sync, hubRows) {
    return sinon.stub(sync, 'httpGet').callsFake(async (path) => {
        const since = Number(/since_id=(\d+)/.exec(path)[1]);
        const limit = Number(/limit=(\d+)/.exec(path)[1]);
        return { schema_version: HUB_SCHEMA_VERSION,
                 rows: hubRows.filter(r => Number(r.id) > since).slice(0, limit), watermark: 5000 };
    });
}

// `n` finalized rounds, ids and round numbers ascending exactly as the hub writes them.
function hubTable(n, status) {
    const out = [];
    for (let i = 1; i <= n; i++)
        out.push({ id: i, round_number: i, coin_pair: 'XCHAIN/USD', price: '1.0' + i,
                   reference_block: 100000 + i, block_timestamp: 1900000000 + (i * 600),
                   status: status || 'finalized' });
    return out;
}

// A fresh indexer's price_snapshots drain is every round the hub has ever finalized, and
// its cost IS the drain: one awaited INSERT round-trip per row - 411,747 rows measured on
// one production hub, ~13 minutes of deferred blocks - reported by a single log line after
// the fact, so a cold start was indistinguishable from a wedge.
//
// These tests pin the two things that changed and, more importantly, the several that must
// not have: the mirror's contents, the accounting, and the stop-at-the-first-unappliable-row
// rule are identical whether a chunk went out as one statement or as N.
describe('HubDbSync price bootstrap throughput and progress @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    it('emits ONE statement per chunk instead of one per row', async function () {
        // The whole point: a fresh node's drain is dominated by round-trips, and the row
        // count is the hub's price history, which only grows.
        const { sync, rows, stmts } = makeSync({ batchApplyRows: 50 });
        stubHub(sync, hubTable(500));

        assert.strictEqual(await sync.bootstrapTable('price_snapshots'), 5000, 'drain should complete');
        assert.strictEqual(rows.length, 500, 'every row the hub served must reach the mirror');
        assert.strictEqual(stmts.length, 10, '500 rows at 50 per chunk is 10 statements, not 500');
        assert.ok(stmts.every(s => s.rows === 50), 'every statement should carry a full chunk');
    });

    it('mirrors exactly what the per-row path mirrors', async function () {
        // Equivalence is the claim that lets this land at all. Same hub table, both paths,
        // compared row for row - including the skipped -> finalized upgrade, which is the
        // one piece of the ODKU body that is consensus-relevant.
        const table = hubTable(120).concat([
            // A round first served as a 'skipped' placeholder and later upgraded, both
            // inside one chunk, so the multi-row statement has to converge them itself.
            { id: 200, round_number: 200, coin_pair: 'XCHAIN/USD', price: null,
              reference_block: 100200, block_timestamp: 1900120000, status: 'skipped' },
            { id: 201, round_number: 200, coin_pair: 'XCHAIN/USD', price: '9.99',
              reference_block: 100200, block_timestamp: 1900120000, status: 'finalized' },
            // And the reverse order, which must NOT clobber the finalized row.
            { id: 202, round_number: 300, coin_pair: 'XCHAIN/USD', price: '7.77',
              reference_block: 100300, block_timestamp: 1900130000, status: 'finalized' },
            { id: 203, round_number: 300, coin_pair: 'XCHAIN/USD', price: null,
              reference_block: 100300, block_timestamp: 1900130000, status: 'skipped' }
        ]);

        const batched = makeSync({ batchApplyRows: 64 });
        stubHub(batched.sync, table);
        await batched.sync.bootstrapTable('price_snapshots');

        const perRow = makeSync({ batchApply: false });
        stubHub(perRow.sync, table);
        await perRow.sync.bootstrapTable('price_snapshots');

        assert.ok(perRow.stmts.every(s => s.rows === 1), 'the control must really be per-row');
        assert.ok(batched.stmts.length < perRow.stmts.length, 'and the batched drain must really batch');

        const sort = (rs) => rs.slice().sort((a, b) => Number(a.round_number) - Number(b.round_number));
        assert.deepStrictEqual(sort(batched.rows), sort(perRow.rows),
            'the batched mirror must be the per-row mirror, row for row');
        const upgraded = batched.rows.find(r => String(r.round_number) === '200');
        assert.strictEqual(String(upgraded.status), 'finalized', 'skipped -> finalized must still upgrade');
        assert.strictEqual(upgraded.price, '9.99');
        const kept = batched.rows.find(r => String(r.round_number) === '300');
        assert.strictEqual(kept.price, '7.77', 'a later skipped row must never clobber a finalized one');
    });
});

describe('HubDbSync price bootstrap throughput and progress @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    it('builds the batched statement from the same source as the per-row statement', async function () {
        // The ODKU body is the consensus-relevant half of this file. Two copies of it would
        // be two chances to diverge, so there is one builder and this is the proof.
        const cols = ['round_number', 'coin_pair', 'price', 'status'];
        const one  = HubDbSync.priceUpsertSql(cols, 1);
        const many = HubDbSync.priceUpsertSql(cols, 3);
        assert.strictEqual(one.split(' ON DUPLICATE KEY UPDATE ')[1],
                           many.split(' ON DUPLICATE KEY UPDATE ')[1],
                           'both arities must carry the identical ODKU body');
        assert.strictEqual(many.split(' ON DUPLICATE KEY UPDATE ')[0],
                           one.split(' ON DUPLICATE KEY UPDATE ')[0] + ', (?, ?, ?, ?), (?, ?, ?, ?)',
                           'the batch is the same statement with more value tuples');

        // And the per-row applier really does emit priceUpsertSql(cols, 1).
        const { sync, doQuery } = makeSync({ batchApply: false });
        await sync.applyRow('price_snapshots', { round_number: 1, coin_pair: 'XCHAIN/USD',
                                                  price: '1.00', status: 'finalized' });
        assert.strictEqual(doQuery.firstCall.args[0], one);
    });

    it('falls back to per-row applies when the batched statement does not land', async function () {
        // doQuery SWALLOWS a non-transactional query error and returns its [] default, so a
        // batch that failed is indistinguishable from one that did nothing. Reading that as
        // failure and re-applying one at a time is what keeps a failed batch from becoming a
        // silent mirror hole.
        const { sync, rows, stmts } = makeSync({ batchApplyRows: 25 }, false);
        stubHub(sync, hubTable(100));

        assert.strictEqual(await sync.bootstrapTable('price_snapshots'), 5000);
        assert.strictEqual(rows.length, 100, 'every row must still reach the mirror');
        assert.ok(stmts.some(s => s.rows > 1), 'the batch was attempted');
        assert.strictEqual(stmts.filter(s => s.rows === 1).length, 100,
            'and every row was then applied on its own');
    });

    it('still stops the page at the first unappliable row', async function () {
        // Batching must not let a bad row be stepped over: an apply that
        // throws has to leave that row and everything after it unapplied, and report the
        // table not-drained so bootstrapAll retries with the barrier shut.
        const { sync, rows } = makeSync({ batchApplyRows: 1000 });
        stubHub(sync, hubTable(40));
        const real = sync.applyRow.bind(sync);
        sinon.stub(sync, 'applyRow').callsFake(async (t, row) => {
            if (Number(row.id) === 17) throw new Error('column does not exist');
            return real(t, row);
        });
        // Force the per-row path, which is where a throwing apply is visible at all.
        sinon.stub(sync, 'applyRowsBatched').resolves(false);

        assert.strictEqual(await sync.bootstrapTable('price_snapshots'), null,
            'a holed drain must not be certified');
        assert.strictEqual(rows.length, 16, 'nothing at or after the bad row may be applied');
        assert.deepStrictEqual(rows.map(r => Number(r.round_number)),
            Array.from({ length: 16 }, (_, i) => i + 1),
            'only rows before the bad row may be applied');
    });
});

describe('HubDbSync price bootstrap throughput and progress @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    it('declines to batch anything but price_snapshots', async function () {
        const { sync } = makeSync();
        assert.strictEqual(await sync.applyRowsBatched('oracle_prices', hubTable(4)), false);
        assert.strictEqual(await sync.applyRowsBatched('cross_chain_matches', hubTable(4)), false);
    });

    it('declines to batch rows whose mirrored columns differ', async function () {
        // One placeholder tuple has to be correct for every row in the statement. A page
        // mixing row shapes goes back to the per-row path rather than misaligning args.
        const { sync } = makeSync();
        const mixed = [hubTable(1)[0], { id: 2, round_number: 2, coin_pair: 'XCHAIN/USD', status: 'finalized' }];
        assert.strictEqual(await sync.applyRowsBatched('price_snapshots', mixed), false);
    });

    it('declines to batch when the rows carry no status column', async function () {
        // Without `status` the per-row applier takes its generic INSERT IGNORE branch, not
        // the price ODKU, and the batch must not silently substitute a different statement.
        const { sync } = makeSync();
        sync.localColumns.resolves(new Set(['id', 'round_number', 'coin_pair', 'price']));
        const noStatus = hubTable(4).map(r => ({ id: r.id, round_number: r.round_number,
                                                 coin_pair: r.coin_pair, price: r.price }));
        assert.strictEqual(await sync.applyRowsBatched('price_snapshots', noStatus), false);
    });

    it('reports a progress counter while a long drain is running', async function () {
        // The operator-facing half of the item: at 15% CPU with no output, a working drain
        // and a wedged one look the same. The counter names rows fetched, rows applied, the
        // page, and the cursor.
        const logged = [];
        sinon.stub(console, 'log').callsFake((...a) => logged.push(a.join(' ')));
        // A real drain of this size takes microseconds; run the wall clock forward past the
        // throttle per reading, so the counter sees the elapsed time a 411k-row drain would.
        let fakeNow = 1750000000000;
        sinon.stub(Date, 'now').callsFake(() => (fakeNow += 20000));

        const { sync } = makeSync({ batchApplyRows: 10, bootstrapProgressMs: 15000 });
        stubHub(sync, hubTable(100));
        await sync.bootstrapTable('price_snapshots');

        const progress = logged.filter(l => /bootstrapping price_snapshots/.test(l));
        assert.ok(progress.length >= 2, 'a long drain must report more than once');
        assert.ok(/\d+ row\(s\) fetched/.test(progress[0]), 'the line must carry a row counter');
        assert.ok(/page \d+/.test(progress[0]), 'and the page it is on');
        assert.ok(/through id \d+/.test(progress[0]), 'and how far through the id space it has read');
    });
});

// Spy on the installed interval pair and keep only the drain's heartbeats (a leaked
// retry loop from another file can re-arm on a fake clock, so a global count misjudges).
function spyDrainHeartbeats() {
    const sb = sinon.createSandbox();
    const armed = sb.spy(global, 'setInterval');
    const cleared = sb.spy(global, 'clearInterval');
    const heartbeats = () => armed.getCalls().filter(c => /bootstrap[\\/]drain\.js/.test(c.stack));
    const allCleared = () => heartbeats().every(c =>
        cleared.getCalls().some(x => x.args[0] === c.returnValue));
    return { heartbeats, allCleared, restore() { sb.restore(); } };
}

describe('HubDbSync drain progress while a page is in flight @regression @tier2', function () {
    let clock;
    afterEach(function () { if (clock) clock.restore(); clock = null; sinon.restore(); });

    // A hub whose first page resolves only after `delayMs` of fake time.
    function slowHub(sync, delayMs) {
        return sinon.stub(sync, 'httpGet').callsFake(() => new Promise(resolve =>
            setTimeout(() => resolve({ schema_version: HUB_SCHEMA_VERSION, rows: hubTable(5), watermark: 5000 }), delayMs)));
    }

    it('logs progress at least every 2 x interval while a slow page is pending', async function () {
        clock = sinon.useFakeTimers({ now: 1750000000000 });
        const stamps = [];
        sinon.stub(console, 'log').callsFake((...a) => {
            if (/bootstrapping price_snapshots/.test(a.join(' '))) stamps.push(Date.now());
        });
        const { sync } = makeSync({ bootstrapProgressMs: 15000 });
        slowHub(sync, 90000);
        const started = Date.now();
        const drain = sync.bootstrapTable('price_snapshots');
        await clock.tickAsync(90000);
        await drain;

        assert.ok(stamps.length >= 3, 'a 90 s page must not leave the drain silent, got ' + stamps.length);
        let prev = started;
        for (const t of stamps) {
            assert.ok(t - prev <= 30000, 'gap ' + (t - prev) + ' ms exceeds 2 x the interval');
            prev = t;
        }
    });

    it('clears the timer when the drain ends or fails and logs nothing afterwards', async function () {
        clock = sinon.useFakeTimers({ now: 1750000000000 });
        const { heartbeats, allCleared, restore } = spyDrainHeartbeats();
        try {
            const logged = [];
            sinon.stub(console, 'log').callsFake((...a) => logged.push(a.join(' ')));
            const { sync } = makeSync({ bootstrapProgressMs: 15000 });
            slowHub(sync, 20000);
            const drain = sync.bootstrapTable('price_snapshots');
            await clock.tickAsync(20000);
            await drain;
            assert.strictEqual(heartbeats().length, 1, 'the drain arms one heartbeat');
            assert.ok(allCleared(), 'no timer may outlive a finished drain');
            const n = logged.length;
            await clock.tickAsync(120000);
            assert.strictEqual(logged.length, n, 'no line after completion');

            const bad = makeSync({ bootstrapProgressMs: 15000 });
            sinon.stub(bad.sync, 'httpGet').rejects(new Error('boom'));
            await bad.sync.bootstrapTable('price_snapshots').catch(() => null);
            assert.strictEqual(heartbeats().length, 2, 'the failed drain arms its own heartbeat');
            assert.ok(allCleared(), 'no timer may outlive a failed drain');
        } finally { restore(); }
    });

});

describe('HubDbSync drain progress switched off @regression @tier2', function () {
    let clock;
    afterEach(function () { if (clock) clock.restore(); clock = null; sinon.restore(); });

    it('stays silent with bootstrapProgressMs = 0', async function () {
        clock = sinon.useFakeTimers({ now: 1750000000000 });
        const logged = [];
        sinon.stub(console, 'log').callsFake((...a) => logged.push(a.join(' ')));
        const { sync } = makeSync();
        sync.bootstrapProgressMs = 0;   // the constructor maps a falsy option to its default
        sinon.stub(sync, 'httpGet').callsFake(() => new Promise(resolve => setTimeout(() => resolve(
            { schema_version: HUB_SCHEMA_VERSION, rows: hubTable(5), watermark: 5000 }), 90000)));
        const drain = sync.bootstrapTable('price_snapshots');
        await clock.tickAsync(90000);
        await drain;
        assert.strictEqual(logged.filter(l => /bootstrapping price_snapshots/.test(l)).length, 0);
    });
});

describe('HubDbSync price bootstrap throughput and progress @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    it('stays silent on a drain that finishes inside the progress interval', async function () {
        // Nothing changes for the small mirrored tables: the counter is for the drain that
        // is long enough to worry an operator, not for every bootstrap.
        const logged = [];
        sinon.stub(console, 'log').callsFake((...a) => logged.push(a.join(' ')));

        const { sync } = makeSync({ batchApplyRows: 10 });   // default 15s interval
        stubHub(sync, hubTable(30));
        await sync.bootstrapTable('price_snapshots');

        assert.strictEqual(logged.filter(l => /bootstrapping price_snapshots/.test(l)).length, 0);
        assert.ok(logged.some(l => /bootstrapped 30 rows into price_snapshots/.test(l)),
            'the end-of-drain summary is unchanged');
    });

    it('announces a drain the hub says is bigger than one page', async function () {
        // The hub states its own MAX(id) per table in the subscription ready message. Where
        // that says the table is large, say so before the first page rather than after the
        // last one.
        const logged = [];
        sinon.stub(console, 'log').callsFake((...a) => logged.push(a.join(' ')));

        const { sync } = makeSync();
        sync._readyMaxIds = { price_snapshots: 411747 };
        stubHub(sync, hubTable(5));
        await sync.bootstrapTable('price_snapshots');

        assert.ok(logged.some(l => /draining price_snapshots from id 0 \(the hub reports 411747/.test(l)),
            'the drain must announce the size the hub told it about');
    });

    it('honours the batching off switch', async function () {
        // Throughput work with no barrier depending on it gets a plain off switch, so an
        // operator who suspects it can take it out of the picture without a code change.
        const { sync, stmts } = makeSync({ batchApply: false });
        stubHub(sync, hubTable(40));
        await sync.bootstrapTable('price_snapshots');
        assert.ok(stmts.every(s => s.rows === 1), 'every statement must be a single row');

        const prev = process.env.HUB_SYNC_BATCH_APPLY;
        process.env.HUB_SYNC_BATCH_APPLY = 'false';
        try {
            const env = makeSync();
            stubHub(env.sync, hubTable(40));
            await env.sync.bootstrapTable('price_snapshots');
            assert.ok(env.stmts.every(s => s.rows === 1), 'HUB_SYNC_BATCH_APPLY=false must disable it too');
        } finally {
            if (prev === undefined) delete process.env.HUB_SYNC_BATCH_APPLY;
            else process.env.HUB_SYNC_BATCH_APPLY = prev;
        }
    });
});

describe('HubDbSync price bootstrap throughput and progress @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    it('emits one statement per default-sized batch of a downloaded page', async function () {
        const { sync, rows, stmts } = makeSync();
        const get = stubHub(sync, hubTable(2501));         // one row past the default batch

        assert.strictEqual(await sync.bootstrapTable('price_snapshots'), 5000);
        assert.strictEqual(rows.length, 2501);
        assert.strictEqual(stmts.length, 2, 'the page must commit as default-sized batches');
        assert.strictEqual(stmts[1].rows, 1);
        assert.strictEqual(stmts[0].rows, 2500);
        assert.match(get.firstCall.args[0], /[?&]limit=10000(?:&|$)/,
            'the client must request the hub handler maximum');
    });

    it('uses the fail-loud write seam for the atomic page statement', async function () {
        const doQuery = sinon.stub().rejects(new Error('non-strict write must not run'));
        const doQueryStrict = sinon.stub().resolves({ affectedRows: 2 });
        const sync = new HubDbSync({ doQuery, doQueryStrict }, { hubUrl: 'http://hub.test' });
        sinon.stub(sync, 'localColumns').resolves(new Set(COLS));

        assert.strictEqual(await sync.applyRowsBatched('price_snapshots', hubTable(2)), true);
        assert.strictEqual(doQueryStrict.callCount, 1);
        assert.strictEqual(doQuery.callCount, 0);
    });
});

// One bounded page: a bound-out row first, then three states of one natural key and a
// second pair, so the batch must keep wire order among the retained rows.
const BOUNDED_PAGE = [
    { id: 1, round_number: 1, coin_pair: 'XCHAIN/USD', price: null,
      reference_block: 1, block_timestamp: 100, status: 'skipped' },
    { id: 7, round_number: 10, coin_pair: 'XCHAIN/USD', price: '1.00',
      reference_block: 10, block_timestamp: 600, status: 'finalized' },
    { id: 7, round_number: 20, coin_pair: 'DOGE/USD', price: '0.10',
      reference_block: 20, block_timestamp: 700, status: 'finalized' },
    { id: 8, round_number: 10, coin_pair: 'XCHAIN/USD', price: null,
      reference_block: 10, block_timestamp: 610, status: 'disputed' },
    { id: 9, round_number: 10, coin_pair: 'XCHAIN/USD', price: null,
      reference_block: 10, block_timestamp: 620, status: 'skipped' },
];

function boundedDrain() {
    return {
        table: 'price_snapshots', pending: BOUNDED_PAGE.map(row => ({ row })), lastId: 0,
        priceHorizon: 1000, priceFloor: 500, priceSkipped: 0, applied: 0, applyErrors: 0,
        preHorizonServed: new Set(), preHorizonRetained: new Set(),
        pricePairHeld: new Map(), pricePairCovered: new Set(), servedPriceKeys: new Set(),
        priceKeysComplete: true, maxServedRound: 0, fetched: BOUNDED_PAGE.length, pagesFetched: 1,
        drainStartedAt: 0, lastProgressAt: Infinity,         // keeps the progress clock out of the comparison
    };
}

describe('HubDbSync price bootstrap throughput and progress @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    it('batches retained bounded rows without changing ordered upsert results', async function () {
        const batched = makeSync();
        const perRow = makeSync({ batchApply: false });
        const batchedDrain = boundedDrain();
        const perRowDrain = boundedDrain();
        await batched.sync.flushPendingRows(batchedDrain);
        await perRow.sync.flushPendingRows(perRowDrain);

        const ordered = rows => rows.slice().sort((a, b) =>
            String(a.coin_pair).localeCompare(String(b.coin_pair)) || Number(a.round_number) - Number(b.round_number));
        assert.deepStrictEqual(ordered(batched.rows), ordered(perRow.rows));
        assert.strictEqual(batched.stmts.length, 1, 'all retained rows must share one page transaction');
        assert.strictEqual(batched.stmts[0].rows, 4, 'the one bound-out row must stay out of the values list');
        assert.strictEqual(batched.rows.find(r => r.coin_pair === 'XCHAIN/USD').status, 'disputed',
            'a dispute must replace finalized content and a later skipped row must not demote it');
        // The drain's accounting, cursor and predecessor state match the per-row drain.
        assert.deepStrictEqual(batchedDrain, perRowDrain);
        assert.deepStrictEqual(batched.sync._drainPositions, perRow.sync._drainPositions);
    });
});
