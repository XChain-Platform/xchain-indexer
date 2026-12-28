/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 *
 * The bulk address ids a LIST uses, against the one by one form on a real MariaDB: the same
 * ids, the same new rows in the same order, and statements that do not grow with the items.
 *
 * Self-skips when TEST_DB_PASS is unset, matching the other DB-backed files here.
 * Run it with bin/run-db-tiers.sh.
 */

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const { decoderQuery, indexerQuery, createDatabases, createDecoderSchema,
        resetDecoderDb, resetIndexerDb, closeAll } = require('./setup/db-connection');
const DecoderSeeder = require('./setup/decoder-seeder');
const { initIndexer, processBlocks, destroyIndexer, destroyFileIndexers } = require('./setup/indexer-launcher');
const { seedGas } = require('./setup/gas-seeder');
const bulkIds = require('../../src/db/lists/bulk_ids.js');

const OWNER = 'msK1rsgNVFPM4cR3X5rngczTKa6EtT4WKD';
const OTHER = 'mjifPngDYQ6HHPNQdGk1kQuFkJWEiQksQp';
const LONG  = 'x'.repeat(119);

// Stored, new, folded by the unique key, over length, references before and after the
// address they name, and texts no id can have.
const TEXTS = [OTHER, 'new', 'NEW', 'new ', 'n\u00e9w', '', '^1', '^4', '^3', '^5', '^0', '^01', '^99999999999999999999999',
    LONG + 'y', LONG + 'yz', LONG + 'Y', '\u{1F600}', LONG + 'a\u{1F600}', '^x', 'a\u0000', OWNER, 'later', '^6', '^7', '^8', '^3'];

describe('bulk address ids for a list @integration', function () {
    this.timeout(300000);
    let seeder, indexer, db;

    before(async function () {
        if (process.env.TEST_DB_PASS === undefined) return this.skip();
        await createDatabases(__filename);
        await createDecoderSchema();
    });
    beforeEach(async function () {
        await resetDecoderDb();
        await resetIndexerDb();
        seeder = new DecoderSeeder(decoderQuery);
        await seedGas(seeder, { blockIndex: 99, addresses: [OWNER] });
        indexer = await initIndexer();
        await seeder.seedBlock(100, 1700060000, [{ source: OWNER, data: 'LIST|0|2||' + OTHER }]);
        await processBlocks(indexer);
        db = indexer.indexerDb;
    });
    afterEach(async function () { if (indexer) await destroyIndexer(indexer); indexer = null; });
    after(async function () {
        if (process.env.TEST_DB_PASS === undefined) return;
        await destroyFileIndexers(__filename);
        await closeAll();
    });

    // Run fn inside a transaction that is always rolled back; answer its result and the rows.
    async function undone(fn) {
        await db.beginTransaction();
        try {
            db.blockIndex = 101;
            const answer = await fn();
            const rows = await db.doQuery('SELECT CAST(id AS CHAR) AS id, address, block_index FROM index_addresses ORDER BY id');
            return { answer, rows: rows.map((row) => [row.id, row.address, Number(row.block_index)]) };
        } finally { await db.rollbackTransaction(); }
    }

    it('reads the ids the one by one lookup reads', async function () {
        const { answer } = await undone(async () => {
            const one = new Map();
            for (const text of TEXTS) one.set(text, await db.getAddressId(text));
            return [one, await bulkIds.addressIds(db, TEXTS)];
        });
        assert.deepStrictEqual(answer[1], answer[0]);
    });

    it('creates the rows the one by one form creates, in every order', async function () {
        for (let turn = 0; turn < TEXTS.length; turn++) {
            const texts = [...TEXTS.slice(turn), ...TEXTS.slice(0, turn)];
            const one = await undone(async () => {
                const ids = new Map();
                for (const text of texts) ids.set(text, await db.createAddress(text));
                return ids;
            });
            const bulk = await undone(() => bulkIds.createAddressIds(db, texts));
            assert.deepStrictEqual(bulk, one, 'starting at text ' + turn);
        }
    });

    it('removes many unknown items in a number of statements that does not grow with them', async function () {
        const [{ id }] = await indexerQuery('SELECT CAST(MAX(action_index) AS CHAR) AS id FROM lists');
        const doQuery = db.doQuery;
        const counts = [];
        let count = 0;
        db.doQuery = function (...args) { count++; return doQuery.apply(this, args); };
        for (const [n, size] of [20, 400].entries()) {
            count = 0;
            const items = Array.from({ length: size }, (_, i) => 'q' + n + '-' + i);
            await seeder.seedBlock(101 + n, 1700060600 + n * 600, [{ source: OWNER, data: 'LIST|1|2|' + id + '||' + items.join('|') }]);
            await processBlocks(indexer);
            counts.push(count);
        }
        assert.ok(counts[1] <= counts[0] + 5, counts.join(' then ') + ' statements');
    });
});
