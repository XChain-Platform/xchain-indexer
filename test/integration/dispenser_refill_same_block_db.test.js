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
 * Dispenser refills and purchases inside ONE block, through whole blocks on a real MariaDB.
 * A refill counts for every later purchase of its block, for a wallet and for a contract as
 * the buyer, and the bulk read answers like the read of one dispenser at every purchase.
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
const { assertBalance, assertHashChain } = require('./setup/assertion-helpers');

const SELLER = 'msK1rsgNVFPM4cR3X5rngczTKa6EtT4WKD';
const BUYER  = 'mjifPngDYQ6HHPNQdGk1kQuFkJWEiQksQp';
const PAYEE  = 'mwGujTXFXMLN2YXqo4mQK4DcKy31DUcwoi';
const T0     = 1700000000;
const FIRST  = 99;

const SHOP = "module.exports={meta:{name:'Shop',description:'Buys from a dispenser.',version:'1.0.0'}," +
    "buy:function(x){x.emit.send({tick:'PAYTOK',quantity:x.getInputParam(0),destination:'" + PAYEE + "'});return 'ok';}};";

let seeder, indexer, height, dispenser, purchases;

const by = (source, data) => ({ source, data });
async function block(...txs){
    height++;
    await seeder.seedBlock(height, T0 + height * 600, txs);
    await processBlocks(indexer);
}
const refill = (amount, rest = '|||') => by(SELLER, 'DISPENSER|2|' + dispenser + '|' + amount + '|' + rest);
const buy    = (count) => by(BUYER, 'SEND|0|PAYTOK|' + count + '|' + PAYEE + '|');
const given  = async () => (await indexerQuery(`SELECT d.give_amount FROM dispenses d
    JOIN index_statuses s ON s.id = d.status_id WHERE s.status = 'valid' ORDER BY d.action_index`)).map(r => String(r.give_amount));
const latestStatus = async () => (await indexerQuery(`SELECT s.status FROM dispenser_statuses d
    JOIN index_statuses s ON s.id = d.status_id WHERE d.dispenser_action_index = ? ORDER BY d.action_index DESC LIMIT 1`, [dispenser]))[0].status;

// Holds every bulk read against the read of one dispenser, inside the block that asks.
function compareReads(){
    const db = indexer.indexerDb, page = db.getDispenserInfoPage;
    if (typeof page !== 'function') return;
    db.getDispenserInfoPage = async function (coin, ids, time, at) {
        const read = await page.call(this, coin, ids, time, at);
        for (const id of ids) {
            const one = await this.getDispenserInfo(coin, id, time, at), bulk = read.get(Number(id));
            assert.deepStrictEqual({ ...bulk, GIVE_REMAINING: String(bulk.GIVE_REMAINING) },
                { ...one, GIVE_REMAINING: String(one.GIVE_REMAINING) });
            purchases++;
        }
        return read;
    };
}

describe('refills and purchases inside one block @integration', function () {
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
        height = FIRST;
        purchases = 0;
        await seedGas(seeder, { blockIndex: FIRST, addresses: [SELLER, BUYER, PAYEE] });
        indexer = await initIndexer();
        await block(by(SELLER, 'ISSUE|0|GIVE|1000|1000|0|given token|1000'), by(BUYER, 'ISSUE|0|PAYTOK|1000|1000|0|payment token|1000'));
        // 10 GIVE for each PAYTOK, with 20 GIVE in escrow; the payee accepts tokens from anybody.
        await block(by(PAYEE, 'ADDRESS|0|||2|'), by(SELLER, 'DISPENSER|0|BTC|GIVE|10|0|20|BTC|PAYTOK|1|' + PAYEE + '||||' + (T0 + 90 * 86400) + '|||'));
        dispenser = Number((await indexerQuery('SELECT action_index FROM dispensers'))[0].action_index);
        compareReads();
    });
    afterEach(async function () { if (indexer) await destroyIndexer(indexer); indexer = null; });
    after(async function () {
        if (process.env.TEST_DB_PASS === undefined) return;
        await destroyFileIndexers(__filename);
        await closeAll();
    });

    it('sells what a refill added earlier in the same block', async function () {
        await block(refill(30), buy(4));
        assert.deepStrictEqual(await given(), ['40']);
        assert.strictEqual(await latestStatus(), 'open');
        await assertBalance(indexerQuery, BUYER, 'GIVE', '40');
        await assertHashChain(indexerQuery);
    });

    it('follows refill, purchase, refill, purchase to the last unit', async function () {
        await block(refill(20), buy(3), refill(30), buy(4));
        assert.deepStrictEqual(await given(), ['30', '40']);
        await assertBalance(indexerQuery, BUYER, 'GIVE', '70');
        await assertBalance(indexerQuery, SELLER, 'GIVE', '930');
    });

    it('sells it to a contract as the buyer', async function () {
        await block(by(BUYER, 'DEPLOY|0|' + Buffer.from(SHOP, 'utf8').toString('base64') + '|500000|'));
        const shop = Number((await indexerQuery('SELECT action_index FROM contracts'))[0].action_index);
        await block(by(BUYER, 'DEPOSIT|0|' + shop + '|PAYTOK|10'));
        await block(refill(30), by(BUYER, 'EXECUTE|0|' + shop + '|buy|4'));
        assert.deepStrictEqual(await given(), ['40']);
        await assertBalance(indexerQuery, 'C:BTC:' + shop, 'GIVE', '40');
    });

    it('keeps an expiration edited in the same block for the next block', async function () {
        await block(refill(10, (T0 + 60 * 86400) + '||'), buy(1));
        assert.deepStrictEqual(await given(), ['10']);
        await block(buy(1));
        assert.deepStrictEqual(await given(), ['10', '10']);
    });
});
