/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 **********************************************************************
 * Unit tests: genesis state-dump importer (src/chain/genesis_dump.js).
 *
 * The importer bulk-loads an UNTRUSTED artifact and its trust is supposed to
 * reduce entirely to the pinned GENESIS_DUMP_HASH. These tests pin the security
 * properties of the read() path with a mock DB (no MariaDB):
 *   - verify-then-import: a pinned-hash mismatch is rejected BEFORE any INSERT;
 *   - SQL identifier injection via table/column names is rejected;
 *   - a malformed structure (row before a table header, missing meta) is rejected;
 *   - a well-formed dump imports and passes the block-hash recompute.
 * The byte-identity vs canonical-injection property is covered by the
 * integration suite (23-genesis-dump-import).
 */

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const zlib   = require('zlib');

const GenesisDump = require('../../../src/chain/genesis_dump');

const util = { isNull: (v) => v === null || v === undefined || v === '' };

// Uncompressed content bytes == concatenation of `JSON.stringify(obj) + '\n'`,
// exactly what write() hashes; gzip to disk. Returns { file, contentHash }.
let counter = 0;
const tempFiles = new Set();

function tempFile(){
    const file = path.join(os.tmpdir(), `xchain-gd-unit-${process.pid}-${counter++}.ndjson.gz`);
    tempFiles.add(file);
    return file;
}

function cleanupTempFiles(){
    for (const file of tempFiles) {
        try { fs.unlinkSync(file); } catch (_) {}
        tempFiles.delete(file);
    }
}

function buildDump(objs){
    let content = objs.map(o => JSON.stringify(o) + '\n').join('');
    let contentHash = crypto.createHash('sha256').update(content).digest('hex');
    let file = tempFile();
    fs.writeFileSync(file, zlib.gzipSync(Buffer.from(content, 'utf8')));
    return { file, contentHash };
}

// Mock DB: records every INSERT so a test can assert nothing was written, and
// returns block hashes that match the dump's recorded meta for the happy path.
function mockDb(expectedHashes, columnDefinitions = { tokens: ['id', 'tick_id'] }){
    let inserts = [];
    const db = {
        inserts,
        async doQuery(sql, args){
            if(/information_schema\.columns/i.test(sql)){
                const defs = columnDefinitions[args[0]] || [];
                return defs.map(def => typeof def === 'string'
                    ? { COLUMN_NAME: def, EXTRA: '', GENERATION_EXPRESSION: '' }
                    : def);
            }
            if(/^\s*INSERT/i.test(sql))
                inserts.push({ sql, args });
            return [];
        },
        async getBlockHashes(){
            return {
                ledger:    { hash: expectedHashes.ledger },
                actions:   { hash: expectedHashes.actions },
                state:     { hash: expectedHashes.state },
                contracts: { hash: expectedHashes.contracts },
            };
        },
    };
    // The batched INSERT is built by the real misc mixin method over this recording
    // doQuery, so the SQL assertions below still read the statement that ships.
    db.listTableWritableColumnNames = require('../../../src/db/misc').listTableWritableColumnNames.bind(db);
    db.insertRowsIntoTable = require('../../../src/db/misc').insertRowsIntoTable.bind(db);
    return db;
}

const HASHES = { ledger: 'aa', actions: 'bb', state: 'cc', contracts: 'dd' };
const META   = {
    version: 1, coin: 'BTC', genesisBlock: 100,
    expectedHashes: HASHES, tableOrder: ['tokens'], rowCounts: { tokens: 1 },
};
const GOOD = [
    { meta: META },
    { t: 'tokens', cols: ['id', 'tick_id'] },
    { r: [1, 5] },
    { r: [2, 6] },
];

describe('GenesisDump.read @regression', function () {
    afterEach(cleanupTempFiles);

    it('verify-then-import: a pinned-hash mismatch is rejected BEFORE any INSERT', async function () {
        const { file } = buildDump(GOOD);
        const db = mockDb(HASHES);
        const gd = new GenesisDump(db, util, { GENESIS_BLOCK: 100, GENESIS_DUMP_HASH: 'f'.repeat(64) });
        await assert.rejects(() => gd.read(file), /dump hash mismatch/i);
        assert.equal(db.inserts.length, 0, 'no rows inserted before the hash gate');
    });

    it('imports a well-formed dump when the pinned hash matches', async function () {
        const { file, contentHash } = buildDump(GOOD);
        const db = mockDb(HASHES);
        const gd = new GenesisDump(db, util, { GENESIS_BLOCK: 100, GENESIS_DUMP_HASH: contentHash });
        const res = await gd.read(file);
        assert.equal(res.rowsImported, 2);
        assert.equal(db.inserts.length, 1, 'one batched INSERT for the two rows');
        assert.match(db.inserts[0].sql, /INSERT INTO `tokens`/);
    });

    it('does not insert schema_migrations rows carried by an older dump', async function () {
        const oldDump = [
            { meta: { ...META, tableOrder: ['schema_migrations', 'tokens'] } },
            { t: 'schema_migrations', cols: ['name', 'checksum', 'mode', 'applied_at'] },
            { r: ['2026-09-12-bridge-tables.sql', 'abc123', 'manual', '2026-09-24T10:00:00.000Z'] },
            { t: 'tokens', cols: ['id', 'tick_id'] },
            { r: [1, 5] },
        ];
        const { file, contentHash } = buildDump(oldDump);
        const db = mockDb(HASHES);
        const gd = new GenesisDump(db, util, { GENESIS_BLOCK: 100, GENESIS_DUMP_HASH: contentHash });

        const result = await gd.read(file);

        assert.equal(result.rowsImported, 1);
        assert.equal(db.inserts.length, 1);
        assert.match(db.inserts[0].sql, /INSERT INTO `tokens`/);
        assert.doesNotMatch(db.inserts[0].sql, /schema_migrations/);
    });

    it('projects an old generated-column header onto writable target columns', async function () {
        const oldDump = [
            { meta: { ...META, tableOrder: ['balances'], rowCounts: { balances: 1 } } },
            { t: 'balances', cols: ['id', 'amount', 'amount_num'] },
            { r: [7, '12.5', '12.500000000000000000'] },
        ];
        const { file, contentHash } = buildDump(oldDump);
        const db = mockDb(HASHES, { balances: [
            { COLUMN_NAME: 'id', EXTRA: 'auto_increment', GENERATION_EXPRESSION: '' },
            { COLUMN_NAME: 'amount', EXTRA: '', GENERATION_EXPRESSION: '' },
            { COLUMN_NAME: 'amount_num', EXTRA: 'VIRTUAL GENERATED',
                GENERATION_EXPRESSION: 'cast(`amount` as decimal(65,18))' },
        ] });
        const insert = db.insertRowsIntoTable;
        db.insertRowsIntoTable = async function(table, cols, rows){
            // MariaDB strict mode raises error 1906 if the generated field is named.
            if(cols.includes('amount_num')){
                const err = new Error('The value specified for generated column amount_num has been ignored');
                err.errno = 1906;
                throw err;
            }
            return insert(table, cols, rows);
        };
        const gd = new GenesisDump(db, util, { GENESIS_BLOCK: 100, GENESIS_DUMP_HASH: contentHash });

        const result = await gd.read(file);

        assert.equal(result.rowsImported, 1);
        assert.equal(db.inserts.length, 1);
        assert.equal(db.inserts[0].sql, 'INSERT INTO `balances` (`id`,`amount`) VALUES (?,?)');
        assert.deepStrictEqual(db.inserts[0].args, [7, '12.5']);
    });

    it('rejects an injected table identifier (unpinned)', async function () {
        const bad = [ { meta: META }, { t: 'tokens`; DROP TABLE tokens; --', cols: ['id'] }, { r: [1] } ];
        const { file } = buildDump(bad);
        const db = mockDb(HASHES);
        const gd = new GenesisDump(db, util, { GENESIS_BLOCK: 100, GENESIS_DUMP_HASH: null });
        await assert.rejects(() => gd.read(file), /invalid SQL identifier/);
        assert.equal(db.inserts.length, 0);
    });

    it('rejects an injected column identifier (unpinned)', async function () {
        const bad = [ { meta: META }, { t: 'tokens', cols: ['id`) VALUES (1) -- '] }, { r: [1] } ];
        const { file } = buildDump(bad);
        const db = mockDb(HASHES);
        const gd = new GenesisDump(db, util, { GENESIS_BLOCK: 100, GENESIS_DUMP_HASH: null });
        await assert.rejects(() => gd.read(file), /invalid SQL identifier/);
        assert.equal(db.inserts.length, 0);
    });

    it('rejects a table header with no columns', async function () {
        const bad = [ { meta: META }, { t: 'tokens', cols: [] }, { r: [1] } ];
        const { file } = buildDump(bad);
        const gd = new GenesisDump(mockDb(HASHES), util, { GENESIS_BLOCK: 100, GENESIS_DUMP_HASH: null });
        await assert.rejects(() => gd.read(file), /missing columns/);
    });
});

describe('GenesisDump.write @regression', function () {
    afterEach(cleanupTempFiles);

    it('leaves a non-empty schema_migrations table out of tableOrder', async function () {
        const file = tempFile();
        const db = mockDb(HASHES);
        db.listTableNames = async () => ['schema_migrations', 'tokens'];
        db.countRowsInTable = async table => table === 'schema_migrations' ? 2 : 1;
        db.listTableWritableColumnNames = async () => ['id'];
        db.readAllRowsByFirstColumn = async () => [{ id: 1 }];
        const gd = new GenesisDump(db, util, { COIN: 'BTC', GENESIS_BLOCK: 100 });

        await gd.write(file);
        const content = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8');
        const meta = JSON.parse(content.split('\n')[0]).meta;

        assert.deepStrictEqual(meta.tableOrder, ['tokens']);
        assert.deepStrictEqual(meta.rowCounts, { tokens: 1 });
        assert.doesNotMatch(content, /schema_migrations/);
    });

    it('omits a generated column from the table header and row payload', async function () {
        const file = tempFile();
        const db = mockDb(HASHES, { balances: [
            { COLUMN_NAME: 'id', EXTRA: 'auto_increment', GENERATION_EXPRESSION: '' },
            { COLUMN_NAME: 'amount', EXTRA: '', GENERATION_EXPRESSION: '' },
            { COLUMN_NAME: 'amount_num', EXTRA: 'VIRTUAL GENERATED',
                GENERATION_EXPRESSION: 'cast(`amount` as decimal(65,18))' },
        ] });
        db.listTableNames = async () => ['balances'];
        db.countRowsInTable = async () => 1;
        let selected;
        db.readAllRowsByFirstColumn = async (table, cols) => {
            selected = { table, cols };
            return [{ id: 7, amount: '12.5', amount_num: '12.500000000000000000' }];
        };
        const gd = new GenesisDump(db, util, { COIN: 'BTC', GENESIS_BLOCK: 100 });

        await gd.write(file);

        const lines = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').trim().split('\n').map(JSON.parse);
        assert.deepStrictEqual(selected, { table: 'balances', cols: ['id', 'amount'] });
        assert.deepStrictEqual(lines[1], { t: 'balances', cols: ['id', 'amount'] });
        assert.deepStrictEqual(lines[2], { r: [7, '12.5'] });
    });

    it('refuses a BIGINT the pool has already rounded past 2^53-1 instead of writing it', async function () {
        const file = tempFile();
        const db = mockDb(HASHES);
        db.listTableNames = async () => ['dispensers'];
        db.countRowsInTable = async () => 1;
        db.listTableWritableColumnNames = async () => ['id', 'expiration'];
        // A stored U64_MAX expiration as bigIntAsNumber reads it back: 2^64.
        db.readAllRowsByFirstColumn = async () => [{ id: 1, expiration: Number('18446744073709551615') }];
        const gd = new GenesisDump(db, util, { COIN: 'BTC', GENESIS_BLOCK: 100 });

        await assert.rejects(gd.write(file), RangeError);
    });
});

describe('GenesisDump.read @regression', function () {
    afterEach(cleanupTempFiles);

    it('rejects a row that precedes any table header (no unbounded buffering)', async function () {
        const bad = [ { meta: META }, { r: [1, 2] } ];
        const { file } = buildDump(bad);
        const db = mockDb(HASHES);
        const gd = new GenesisDump(db, util, { GENESIS_BLOCK: 100, GENESIS_DUMP_HASH: null });
        await assert.rejects(() => gd.read(file), /row before any table header/);
        assert.equal(db.inserts.length, 0);
    });

    it('rejects a dump whose block does not match GENESIS_BLOCK', async function () {
        const { file } = buildDump(GOOD);
        const gd = new GenesisDump(mockDb(HASHES), util, { GENESIS_BLOCK: 999, GENESIS_DUMP_HASH: null });
        await assert.rejects(() => gd.read(file), /!= configured GENESIS_BLOCK/);
    });

    it('halts when the recomputed block hashes differ from the dump record', async function () {
        const { file } = buildDump(GOOD);
        const db = mockDb({ ledger: 'XX', actions: 'bb', state: 'cc', contracts: 'dd' });
        const gd = new GenesisDump(db, util, { GENESIS_BLOCK: 100, GENESIS_DUMP_HASH: null });
        await assert.rejects(() => gd.read(file), /hash verification failed \(ledger\)/);
    });

    it('rejects a dump missing its meta header', async function () {
        const bad = [ { t: 'tokens', cols: ['id'] }, { r: [1] } ];
        const { file } = buildDump(bad);
        const gd = new GenesisDump(mockDb(HASHES), util, { GENESIS_BLOCK: 100, GENESIS_DUMP_HASH: null });
        await assert.rejects(() => gd.read(file), /missing meta header/);
    });
});

// The write() side's value normalizer. Every value in the artifact is emitted
// through it, and the artifact's bytes are what GENESIS_DUMP_HASH pins, so a
// value it cannot represent exactly must stop generation rather than ship
// rounded.
describe('GenesisDump._scalar @regression', function () {

    const gd = () => new GenesisDump(mockDb(HASHES), util, { GENESIS_BLOCK: 100, GENESIS_DUMP_HASH: null });

    it('passes representable values through unchanged', function () {
        const g = gd();
        assert.strictEqual(g.scalar(undefined), null);
        assert.strictEqual(g.scalar(null), null);
        assert.strictEqual(g.scalar(42), 42);
        assert.strictEqual(g.scalar('abc'), 'abc');
        assert.strictEqual(g.scalar(0n), 0);
        assert.strictEqual(g.scalar(BigInt(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
        assert.strictEqual(g.scalar(-BigInt(Number.MAX_SAFE_INTEGER)), -Number.MAX_SAFE_INTEGER);
    });

    it('throws rather than silently rounding a BigInt past 2^53-1', function () {
        const g = gd();
        const tooBig = BigInt(Number.MAX_SAFE_INTEGER) + 2n;
        // Number(tooBig) rounds to a nearby double instead of failing, which is
        // exactly the silent corruption the guard exists to stop.
        assert.notStrictEqual(Number(tooBig).toString(), tooBig.toString());
        assert.throws(() => g.scalar(tooBig), RangeError);
        assert.throws(() => g.scalar(-tooBig), RangeError);
    });

    it('throws on a Number past 2^53-1, which the pool has already rounded', function () {
        const g = gd();
        assert.strictEqual(g.scalar(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
        assert.strictEqual(g.scalar(-Number.MAX_SAFE_INTEGER), -Number.MAX_SAFE_INTEGER);
        assert.strictEqual(g.scalar(1.5), 1.5);
        for (const v of [2 ** 53, Number.MAX_SAFE_INTEGER + 2, -(2 ** 53), 2 ** 64])
            assert.throws(() => g.scalar(v), RangeError, `scalar(${v})`);
    });
});
