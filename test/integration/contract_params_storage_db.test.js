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
 * Contract actions whose parameters do not fit contract_executions.input_params, each
 * run through a whole block on a real MariaDB. The block must commit, the ordinary
 * transfer beside it must settle, and the next block must follow.
 *
 * Self-skips when TEST_DB_PASS is unset, matching the other DB-backed files here.
 * Run it with bin/run-db-tiers.sh.
 */

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const crypto = require('crypto');

const { decoderQuery, indexerQuery, createDatabases, createDecoderSchema,
        resetDecoderDb, resetIndexerDb, closeAll } = require('./setup/db-connection');
const DecoderSeeder = require('./setup/decoder-seeder');
const { initIndexer, processBlocks, destroyIndexer, destroyFileIndexers } = require('./setup/indexer-launcher');
const { seedGas } = require('./setup/gas-seeder');
const { assertBalance, assertBlockCount, assertHashChain } = require('./setup/assertion-helpers');

const OWNER = 'msK1rsgNVFPM4cR3X5rngczTKa6EtT4WKD';
const OTHER = 'mjifPngDYQ6HHPNQdGk1kQuFkJWEiQksQp';
const T0    = 1700000000;
const FITS  = 'a'.repeat(65535);
const LONG  = 'a'.repeat(65536);
const WIDE  = '\u00e9'.repeat(32768);

const CODE = "module.exports={meta:{name:'Size',description:'Records the size of its first argument.',version:'1.0.0'}," +
    "initialize:function(x){x.state.set('made',String(x.getInputParam(0).length));}," +
    "run:function(x){x.state.set('ran',String(x.getInputParam(0).length));}};";
const B64  = Buffer.from(CODE, 'utf8').toString('base64');
const HASH = crypto.createHash('sha256').update(CODE).digest('hex');
const deploy = (params) => 'DEPLOY|0|' + B64 + '|500000|' + params;

let seeder, indexer, height;

const block = async (...wires) => {
    await seeder.seedBlock(++height, T0 + height * 600, wires.map((data) => ({ source: OWNER, data })));
    await processBlocks(indexer);
};
const executions = () => indexerQuery(
    `SELECT e.action_index, e.input_params AS params, s.status AS status FROM contract_executions e
     JOIN index_statuses s ON s.id = e.status_id ORDER BY e.action_index`);
const stateOf = async (key) => {
    const rows = await indexerQuery('SELECT state_value FROM contract_state WHERE state_key = ? ORDER BY id DESC LIMIT 1', [key]);
    return rows.length ? JSON.parse(rows[0].state_value) : null;
};

// Runs the wire in one block beside an ordinary transfer, then one more block, and returns its row.
async function settles(wire) {
    const before = (await executions()).length;
    await block(wire, 'SEND|0|PLAIN|5|' + OTHER + '|beside');
    await block('SEND|0|PLAIN|1|' + OTHER + '|after');
    await assertBalance(indexerQuery, OTHER, 'PLAIN', '6');
    await assertBlockCount(indexerQuery, height - 98);
    await assertHashChain(indexerQuery);
    const rows = await executions();
    assert.strictEqual(rows.length, before + 1, 'the action leaves one execution row');
    return rows[rows.length - 1];
}

describe('contract parameters past their column, through a whole block @integration', function () {
    this.timeout(300000);

    before(async function () {
        if (process.env.TEST_DB_PASS === undefined) return this.skip();
        require('xchain-vm');
        await createDatabases(__filename);
        await createDecoderSchema();
    });
    beforeEach(async function () {
        await resetDecoderDb();
        await resetIndexerDb();
        seeder = new DecoderSeeder(decoderQuery);
        height = 99;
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

    it('commits the block of a refused call', async function () {
        const row = await settles('EXECUTE|0|999999|run|' + LONG);
        assert.match(row.status, /^invalid/);
        assert.strictEqual(row.params, null);
    });

    it('commits the block of a refused publish', async function () {
        const row = await settles('DEPLOY|0|!|500000|' + WIDE);
        assert.match(row.status, /^invalid/);
        assert.strictEqual(row.params, null);
    });

    it('commits the block of an accepted publish and hands the contract the whole value', async function () {
        const row = await settles(deploy(LONG));
        assert.strictEqual(row.status, 'valid');
        assert.strictEqual(row.params, null);
        assert.strictEqual(await stateOf('made'), String(LONG.length));
    });

    it('commits the block of an accepted call and hands the contract the whole value', async function () {
        await block(deploy('x'));
        const [contract] = await indexerQuery('SELECT action_index FROM contracts');
        const row = await settles('EXECUTE|0|' + contract.action_index + '|run|' + LONG);
        assert.strictEqual(row.status, 'valid');
        assert.strictEqual(row.params, null);
        assert.strictEqual(await stateOf('ran'), String(LONG.length));
    });

    it('refuses a publish in pieces that would have to wait with such a value, at no charge', async function () {
        const row = await settles('DEPLOY|2|' + HASH + '|500000|' + LONG);
        assert.strictEqual(row.status, 'invalid: CONSTRUCTOR_PARAMS (exceeds 65535 bytes)');
        const debits = await indexerQuery('SELECT COUNT(*) AS n FROM debits WHERE action_index = ?', [row.action_index]);
        assert.strictEqual(Number(debits[0].n), 0);
    });

    // These pass with or without the size check: a storable value keeps its stored result.
    for (const [name, value] of [['of exactly the column size', FITS], ['past it only by trailing spaces', FITS + '   ']]) {
        it('stores a value ' + name + ' as before', async function () {
            const row = await settles('EXECUTE|0|999999|run|' + value);
            assert.ok(row.params === FITS, 'stored ' + (row.params === null ? 'NULL' : row.params.length + ' characters'));
        });
    }

    it('lets a publish in pieces wait with a value of exactly the column size, then runs with it', async function () {
        const waiting = await settles('DEPLOY|2|' + HASH + '|500000|' + FITS);
        assert.strictEqual(waiting.status, 'pending: CODE_HASH (awaiting chunks)');
        assert.ok(waiting.params === FITS);
        await block('DEPLOY|4|' + HASH + '|0|1|' + B64);
        assert.strictEqual(await stateOf('made'), String(FITS.length));
    });
});
