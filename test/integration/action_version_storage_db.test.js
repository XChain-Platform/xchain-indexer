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
 * Every dispatched action with a version number actions.action_format cannot hold, each
 * run through a whole block on a real MariaDB, alone and inside a BATCH. The block must
 * commit and the ordinary transfer beside it must settle.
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
const { DISPATCHED_ACTIONS } = require('../../src/actions/actions_class/dispatch.js');

const OWNER = 'msK1rsgNVFPM4cR3X5rngczTKa6EtT4WKD';
const OTHER = 'mjifPngDYQ6HHPNQdGk1kQuFkJWEiQksQp';
const T0    = 1700000000;

// Negative, over the byte, past every number, and a fraction with no leading digit.
const VERSIONS = ['-1', '1000e-1', '1' + '0'.repeat(400) + 'e-400', '.0'];

describe('a version number past its column, through a whole block @integration', function () {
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

    it('commits the block for every dispatched action', async function () {
        for (const version of VERSIONS)
            for (const action of [...DISPATCHED_ACTIONS, 'NOSUCH']) await commits(action + '|' + version + '|1|1|1');
        const [row] = await indexerQuery('SELECT COUNT(*) AS n FROM actions WHERE action_format IS NULL');
        assert.ok(Number(row.n) > VERSIONS.length * DISPATCHED_ACTIONS.size / 2, 'the actions are stored without a version');
        await assertHashChain(indexerQuery);
    });

    it('commits the block for every dispatched action inside a BATCH', async function () {
        for (const version of VERSIONS)
            for (const action of DISPATCHED_ACTIONS) await commits('BATCH|0|' + action + '|' + version + '|1|1|1');
        await assertHashChain(indexerQuery);
    });
});
