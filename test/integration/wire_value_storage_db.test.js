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
 * Every field of every wire format given a value its column, its lookup or the block hash
 * cannot take, run through whole blocks on a real MariaDB. Each block must commit and the
 * ordinary transfer beside it must settle.
 *
 * Self-skips when TEST_DB_PASS is unset, matching the other DB-backed files here.
 * Run it with bin/run-db-tiers.sh.
 */

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const { decoderQuery, indexerQuery, createDatabases, createDecoderSchema,
        resetDecoderDb, resetIndexerDb, closeAll } = require('./setup/db-connection');
const assert = require('assert');
const DecoderSeeder = require('./setup/decoder-seeder');
const { initIndexer, processBlocks, destroyIndexer, destroyFileIndexers } = require('./setup/indexer-launcher');
const { seedGas } = require('./setup/gas-seeder');
const { assertBalance, assertHashChain } = require('./setup/assertion-helpers');

const OWNER = 'msK1rsgNVFPM4cR3X5rngczTKa6EtT4WKD';
const OTHER = 'mjifPngDYQ6HHPNQdGk1kQuFkJWEiQksQp';
const THIRD = 'midSACfDe3qAxJZZXA9gkwBZgPqJJUpy1w';
const T0    = 1700000000;

// Numeric text worth 1 whose leading digits read as an infinite number.
const LONG = '1' + '0'.repeat(400) + 'e-400';
// Exponents, fractions on both sides of zero, an index past 64 bits, a zero byte and malformed decimals.
const VALUES = ['1e-400', '0e999', '1e-600000000', '.5', LONG, '18446744073709551615', 'A\u0000B', '-1,0', '-0.4'];

describe('wire values nothing can store, through a whole block @integration', function () {
    this.timeout(600000);
    let seeder, indexer, height, sent;

    before(async function () {
        if (process.env.TEST_DB_PASS === undefined) return this.skip();
        await createDatabases(__filename);
        await createDecoderSchema();
    });
    beforeEach(async function () {
        await resetDecoderDb();
        await resetIndexerDb();
        seeder = new DecoderSeeder(decoderQuery);
        height = 99;
        sent = 0;
        await seedGas(seeder, { blockIndex: 99, addresses: [OWNER] });
        indexer = await initIndexer();
        await block('ISSUE|0|PLAIN|100000|1000|0|plain token|100000');
    });
    afterEach(async function () { if (indexer) await destroyIndexer(indexer); indexer = null; });
    after(async function () {
        if (process.env.TEST_DB_PASS === undefined) return;
        await destroyFileIndexers(__filename);
        await closeAll();
    });

    async function block(...wires) {
        await seeder.seedBlock(++height, T0 + height * 600, wires.map((data) => ({ source: OWNER, data })));
        await processBlocks(indexer);
    }
    async function commits(...wires) {
        await block(...wires, 'SEND|0|PLAIN|1|' + OTHER + '|beside');
        await assertBalance(indexerQuery, OTHER, 'PLAIN', String(++sent));
    }
    async function statusOf(table) {
        const [row] = await indexerQuery('SELECT s.status FROM ' + table + ' t JOIN index_statuses s ON s.id=t.status_id ORDER BY t.action_index DESC LIMIT 1');
        return row ? row.status : 'no row';
    }

    it('commits a block for every field of every format', async function () {
        const formats = Object.entries(indexer.actions).filter(([, handler]) => handler && handler.formats)
            .flatMap(([key, handler]) => Object.entries(handler.formats).map(([version, text]) => [key.toUpperCase(), version, text]));
        assert.ok(formats.length > 50, 'the handlers list their formats');
        for (const [action, version, text] of formats) {
            const fields = text.split('|').slice(1).filter((field) => !field.includes('...'));
            const wires = fields.flatMap((_, at) => VALUES.map((value) =>
                [action, version, ...fields.map((name, i) => i === at ? value : name === 'TICK' ? 'PLAIN' : '1')].join('|')));
            await commits(...wires);
        }
        await assertHashChain(indexerQuery);
    });

    it('refuses a value on an action every other rule accepts', async function () {
        const now = T0 + (height + 2) * 600;
        const feed = (deadline, window) => 'BET|0|label|yes,no|PLAIN|0|' + deadline + '|' + window + '|||||';
        for (const [table, wire, status] of [
            ['bet_feeds', feed(now + 90000, '1e-400'), 'invalid: REFUND_WINDOW (format)'],
            ['bet_feeds', feed('1e-400', ''), 'invalid: DEADLINE (format)'],
            ['issues', 'ISSUE|0|ANEW|1000|10|-1,0||5', 'invalid: DECIMALS (format)'],
            ['issues', 'ISSUE|0|BNEW|1000|10|2000000000,||5', 'invalid: DECIMALS (format)'],
            ['issues', 'ISSUE|0|CNEW|1000|10|900000000,||5', 'valid'],
            ['votes', 'VOTE|1|.5|0', 'no row'],
            ['votes', 'VOTE|1|' + LONG + '|0', 'no row'],
            ['polls', 'VOTE|0|PLAIN|' + (height + 90) + '|a,b|1|approval|balance|0.1|1|1||q||' + LONG + '|onPoll|||1', 'invalid: CALLBACK_CONTRACT (contract callbacks disabled)'],
            ['polls', 'VOTE|0|PLAIN|' + (height + 90) + '|a,b|1|approval|balance|0.1|1|1||q||.5|onPoll|||1', 'invalid: CALLBACK_CONTRACT (contract callbacks disabled)'],
            ['addresses', 'ADDRESS|0|1e-600000000|0|1', 'valid'],
        ]) {
            await commits(wire);
            assert.strictEqual(await statusOf(table), status, wire);
        }
        await assertHashChain(indexerQuery);
    });

    it('commits a transfer and a burn of more legs than a stored position can count', async function () {
        await commits('SEND|1|PLAIN|' + '|x|'.repeat(65540));
        const [bulk] = await indexerQuery('SELECT MAX(leg_ordinal) AS last, COUNT(*) AS legs FROM sends WHERE action_index=(SELECT MAX(action_index) FROM sends GROUP BY action_index HAVING COUNT(*)>9 LIMIT 1)');
        assert.deepStrictEqual([Number(bulk.last), Number(bulk.legs) >= 65540], [65535, true]);
        // One row at the last position, then the next leg of the same action through the per-leg writers.
        await indexerQuery('INSERT INTO sends (action_index, leg_ordinal) VALUES (900000001, 65535)');
        await indexerQuery('INSERT INTO destroys (action_index, leg_ordinal) VALUES (900000001, 65535)');
        const leg = { ACTION_INDEX: 900000001, TICK: 'PLAIN', DESTINATION: OTHER, AMOUNT: '1', MEMO: 'm', STATUS: 'valid' };
        await indexer.indexerDb.createSend(leg);
        await indexer.indexerDb.createDestroy(leg);
        for (const table of ['sends', 'destroys']) {
            const rows = await indexerQuery('SELECT leg_ordinal FROM ' + table + ' WHERE action_index=900000001');
            assert.deepStrictEqual(rows.map((row) => Number(row.leg_ordinal)), [65535, 65535], table);
        }
    });

    it('stores 0 for a negative fraction a chunked publish carries', async function () {
        const chunk = (index, total) => ['DEPLOY', 4, 'a'.repeat(64), index, total, 'aGVsbG8='].join('|');
        for (const wire of [chunk('-0.4', '2'), chunk('0', '-0.4')]) {
            await commits(wire);
            assert.match(await statusOf('deploy_chunks'), /^invalid: /);
        }
        const rows = await indexerQuery('SELECT chunk_index, total_chunks FROM deploy_chunks ORDER BY action_index');
        assert.deepStrictEqual(rows.map((row) => [Number(row.chunk_index), Number(row.total_chunks)]), [[0, 2], [0, 0]]);
        await assertHashChain(indexerQuery);
    });

    it('stores the list a token names in a padded spelling', async function () {
        await commits('LIST|0|2||' + THIRD);
        const [list] = await indexerQuery('SELECT CAST(MAX(action_index) AS CHAR) AS id FROM lists');
        const padded = list.id + '0'.repeat(30) + 'e-30';
        await commits('ISSUE|5|PLAIN||' + padded + '|');
        assert.strictEqual(await statusOf('issues'), 'valid');
        const [token] = await indexerQuery('SELECT CAST(t.block_list AS CHAR) AS id FROM tokens t JOIN index_tickers i ON i.id=t.tick_id WHERE i.tick=?', ['PLAIN']);
        assert.strictEqual(token.id, list.id);
        await assertHashChain(indexerQuery);
    });
});
