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
 * A contract that emits text wider than its column, and a contract publish whose code hash
 * the lookup cannot compare, run through whole blocks on a real MariaDB. Each block must
 * commit with an ordinary refusal and the transfer beside it must settle.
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
const T0    = 1700000000;
const KIT   = 'module.exports={ meta:{ name:"Kit", description:"Emits what it is given.", version:"1.0.0" }, ' +
    'emit:function(x){ x.emit[x.getInputParam(0)](JSON.parse(x.getInputParam(1))); return "ok"; } };';

describe('contract text and code hashes past their columns, through a whole block @integration', function () {
    this.timeout(300000);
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
        await block('ISSUE|0|PLAIN|1000|1000|0|plain token|1000');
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
    async function commits(wire) {
        await block(wire, 'SEND|0|PLAIN|1|' + OTHER + '|beside');
        await assertBalance(indexerQuery, OTHER, 'PLAIN', String(++sent));
    }
    async function lastRow(sql) {
        const [row] = await indexerQuery(sql + ' ORDER BY t.action_index DESC LIMIT 1');
        return row;
    }

    it('reverts the call when a contract emits text its action refuses', async function () {
        await commits('DEPLOY|0|' + Buffer.from(KIT).toString('base64') + '|1000000|');
        const kit = await lastRow('SELECT t.action_index AS id, s.status FROM contracts t JOIN index_statuses s ON s.id=t.status_id');
        assert.strictEqual(kit.status, 'valid');
        const wide = 'A'.repeat(300);
        for (const [action, params, reason] of [
            ['broadcast', { message: wide, value: '1' }, 'MESSAGE (length)'],
            ['broadcast', { message: 'hello', value: '0.' + '1'.repeat(30) }, 'VALUE (length)'],
            ['file', { name: wide, type: 'text/plain', title: 't' }, 'NAME (length)'],
            ['file', { name: 'a.txt', type: 'text/plain', title: wide }, 'TITLE (length)'],
            ['issue', { tick: 'EMITTED', maxSupply: '1000', maxMint: '10', decimals: '8', description: wide }, 'DESCRIPTION (length)'],
        ]) {
            await commits(['EXECUTE|0', kit.id, 'emit', action, JSON.stringify(params)].join('|'));
            const run = await lastRow('SELECT t.error_message AS error, s.status FROM contract_executions t JOIN index_statuses s ON s.id=t.status_id');
            assert.notStrictEqual(run.status, 'valid', action);
            assert.ok(String(run.error).includes(reason), action + ': ' + run.error);
        }
        await commits(['EXECUTE|0', kit.id, 'emit', 'broadcast', JSON.stringify({ message: 'A'.repeat(250), value: '1' })].join('|'));
        const kept = await lastRow('SELECT t.message FROM broadcasts t');
        assert.strictEqual(kept.message, 'A'.repeat(250), 'text that fits is stored as emitted');
        await assertHashChain(indexerQuery);
    });

    it('refuses a chunked publish under a code hash no group can carry', async function () {
        for (const wire of ['DEPLOY|2|\u{1F600}|1000000|', 'DEPLOY|3|' + 'a'.repeat(63) + '\u{1F600}|1000000||100|BURN']) {
            await commits(wire);
            const row = await lastRow('SELECT s.status FROM contracts t JOIN index_statuses s ON s.id=t.status_id');
            assert.strictEqual(row.status, 'invalid: CODE_HASH (format)');
        }
        await assertHashChain(indexerQuery);
    });
});
