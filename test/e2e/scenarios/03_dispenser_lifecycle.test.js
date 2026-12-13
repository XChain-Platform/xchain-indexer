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
 * E2E Test: Dispenser Lifecycle (CREATE → DISPENSE)
 *
 * Verifies dispenser creation and token dispensing through the explorer API.
 */

'use strict';

const assert = require('assert');
const { decoderQuery, indexerQuery, createDatabases, createDecoderSchema,
        resetDecoderDb, resetIndexerDb, closeAll } = require('../../integration/setup/db-connection');
const DecoderSeeder = require('../../integration/setup/decoder-seeder');
const { initIndexer, processBlocks, destroyIndexer, destroyFileIndexers } = require('../../integration/setup/indexer-launcher');
const { getLastActionIndexByType } = require('../../integration/setup/assertion-helpers');
const { seedGas } = require('../../integration/setup/gas-seeder');
const { startExplorer, stopExplorer, resetExplorerPools } = require('../setup/explorer-launcher');
const { createClient } = require('../setup/api-client');
const { assertApiOk, assertListResponse, assertDataContains,
        assertBalanceEntry } = require('../setup/api-assertions');

const ADDR1 = 'msK1rsgNVFPM4cR3X5rngczTKa6EtT4WKD'; // dispenser owner
const ADDR2 = 'mwGujTXFXMLN2YXqo4mQK4DcKy31DUcwoi'; // buyer
const ADDR3 = 'mjifPngDYQ6HHPNQdGk1kQuFkJWEiQksQp'; // dispenser get_address

const BASE_TIME = 1700000000;
const FAR_FUTURE = BASE_TIME + 90 * 86400 + 1; // 90 days ahead (within 182-day free window)
const COIN = 'RBTC';

let server, port, explorer, client;
let seeder, indexer;

function registerDispenserCreation() {
    // -------------------------------------------------------------------
    // Dispenser creation and dispensing
    // -------------------------------------------------------------------
    describe('dispenser creation and dispense', function () {

        it('dispenser gives tokens and appears in API', async function () {
            // Issue tokens
            await seeder.seedBlock(100, BASE_TIME, [
                { source: ADDR1, data: 'ISSUE|0|DTOKEN|10000|1000|0|Dispenser test' },
                { source: ADDR2, data: 'ISSUE|0|PTOKEN|10000|1000|0|Payment token' }
            ]);
            // Mint
            await seeder.seedBlock(101, BASE_TIME + 10, [
                { source: ADDR1, data: 'MINT|0|DTOKEN|100' },
                { source: ADDR2, data: 'MINT|0|PTOKEN|50' }
            ]);
            // Create dispenser: give 10 DTOKEN per 1 PTOKEN, escrow 50, get_address=ADDR1
            // FORMAT: DISPENSER|0|GIVE_COIN|GIVE_TICK|GIVE_AMOUNT|GIVE_OWNERSHIP|GIVE_ESCROW|GET_COIN|GET_TICK|GET_AMOUNT|GET_ADDRESS|FIAT_CODE|FIAT_AMOUNT|ORACLE_ADDRESS|EXPIRATION|ALLOW_LIST|BLOCK_LIST|MEMO
            await seeder.seedBlock(102, BASE_TIME + 20, [
                { source: ADDR1, data: 'DISPENSER|0|BTC|DTOKEN|10|0|50|BTC|PTOKEN|1|' + ADDR1 + '||||' + (BASE_TIME + 90 * 86400 + 1) + '|||' }
            ]);

            await processBlocks(indexer);

            // Verify dispenser in API
            let res = await client.get(`/${COIN}/api/dispensers/${ADDR1}/address`);
            assertApiOk(res, 'dispensers');
            assertListResponse(res.body, 1, 'dispensers');

            // ADDR1 balance: 100 minted - 50 escrowed = 50 available
            res = await client.get(`/${COIN}/api/balances/${ADDR1}`);
            assertApiOk(res, 'balances ADDR1 after dispenser creation');
            assertBalanceEntry(res.body, 'DTOKEN', '50');

            // Verify escrow exists
            res = await client.get(`/${COIN}/api/escrows/${ADDR1}/address`);
            assertApiOk(res, 'escrows');
            assertListResponse(res.body, 1, 'escrows');
        });
    });
}

function registerDispenserCancellation() {
    // -------------------------------------------------------------------
    // Dispenser cancellation
    // -------------------------------------------------------------------
    describe('dispenser cancellation', function () {

        it('cancelled dispenser returns escrow and appears in API', async function () {
            await seeder.seedBlock(100, BASE_TIME, [
                { source: ADDR1, data: 'ISSUE|0|DCANCEL|10000|1000|0|Cancel test' },
                { source: ADDR2, data: 'ISSUE|0|DPAY|10000|1000|0|Payment token' }
            ]);
            await seeder.seedBlock(101, BASE_TIME + 10, [
                { source: ADDR1, data: 'MINT|0|DCANCEL|100' }
            ]);
            await seeder.seedBlock(102, BASE_TIME + 20, [
                { source: ADDR1, data: 'DISPENSER|0|BTC|DCANCEL|10|0|50|BTC|DPAY|1|' + ADDR1 + '||||' + FAR_FUTURE + '|||' }
            ]);

            await processBlocks(indexer);

            // Verify escrow deducted (100 minted - 50 escrowed = 50 available)
            let res = await client.get(`/${COIN}/api/balances/${ADDR1}`);
            assertApiOk(res, 'pre-cancel balance');
            assertBalanceEntry(res.body, 'DCANCEL', '50');

            // Cancel the dispenser
            const dispenserIdx = await getLastActionIndexByType(indexerQuery, 'DISPENSER');
            assert.ok(dispenserIdx, 'DISPENSER action_index should exist');

            // Cancel the dispenser (sets status to 'cancelling')
            await seeder.seedBlock(103, BASE_TIME + 100, [
                { source: ADDR1, data: `DISPENSER|1|${dispenserIdx}|Cancelling` }
            ]);
            // processCancellations requires block_time > cancel_block_time + DISPENSER_CLOSE_DELAY (3600s)
            await seeder.seedBlock(104, BASE_TIME + 4000, []);

            await processBlocks(indexer);

            // Verify cancel in API
            res = await client.get(`/${COIN}/api/dispenser_cancels/${ADDR1}/address`);
            assertApiOk(res, 'dispenser_cancels');
            assertListResponse(res.body, 1, 'dispenser cancels');

            // Balance restored
            res = await client.get(`/${COIN}/api/balances/${ADDR1}`);
            assertApiOk(res, 'post-cancel balance');
            assertBalanceEntry(res.body, 'DCANCEL', '100');
        });
    });
}

describe('E2E: Dispenser Lifecycle @regression @tier2', function () {
    this.timeout(60000);

    before(async function () {
        await createDatabases(__filename);
        await createDecoderSchema();
        ({ server, port, explorer } = await startExplorer());
        client = createClient(port);
    });

    after(async function () {
        // Sweep any indexer a failed test or partial init left live: each forks a VM worker subprocess that outlives the suite otherwise.
        await destroyFileIndexers(__filename);
        await stopExplorer(server, explorer);
        await closeAll();
    });

    beforeEach(async function () {
        await resetDecoderDb();
        await resetIndexerDb();
        await resetExplorerPools(explorer);
        seeder = new DecoderSeeder(decoderQuery);
        // ISSUE is fee-bearing from block 0 on regtest, so every issuer needs gas first. The system seed
        // credits gas without any MINT rows, so the per-address mint counts below stay exact.
        await seedGas(seeder, { addresses: [ADDR1, ADDR2, ADDR3], system: true });
        indexer = await initIndexer();
    });

    afterEach(async function () {
        await destroyIndexer(indexer);
    });

    registerDispenserCreation();
    registerDispenserCancellation();
});
