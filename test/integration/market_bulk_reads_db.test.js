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
 * Orders, swaps and address lists created, edited and used inside ONE block, through whole
 * blocks on a real MariaDB. At every match the bulk read answers like the read of one record.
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
const OTHER  = 'mwGujTXFXMLN2YXqo4mQK4DcKy31DUcwoi';
const T0     = 1700000000;
const FIRST  = 99;
const LATER  = T0 + 60 * 86400;

let seeder, indexer, height, compared;

const by = (source, data) => ({ source, data });
async function block(...txs){
    height++;
    await seeder.seedBlock(height, T0 + height * 600, txs);
    await processBlocks(indexer);
}
const plain = (record) => Object.fromEntries(Object.entries(record).map(([key, value]) => [key, value === null ? null : String(value)]));
const last  = async () => Number((await indexerQuery('SELECT MAX(action_index) AS n FROM actions'))[0].n);

// Holds a bulk read against the read of one record, inside the block that asks.
function compareReads(bulk, single){
    const db = indexer.indexerDb, read = db[bulk];
    assert.strictEqual(typeof read, 'function');
    db[bulk] = async function (wanted) {
        const found = await read.call(this, wanted);
        for (const record of found) {
            assert.deepStrictEqual(plain(record), plain(await this[single]('', record.ACTION_INDEX)));
            compared.push(record.ACTION_INDEX);
        }
        return found;
    };
}

describe('orders, swaps and lists used in the block that wrote them @integration', function () {
    this.timeout(300000);

    before(async function () {
        if (process.env.TEST_DB_PASS === undefined) return this.skip();
        await createDatabases(__filename);
        await createDecoderSchema();
    });
    beforeEach(async function () {
        await resetDecoderDb();
        await resetIndexerDb();
        seeder = new DecoderSeeder(decoderQuery);
        height = FIRST;
        compared = [];
        await seedGas(seeder, { blockIndex: FIRST, addresses: [SELLER, BUYER, OTHER] });
        indexer = await initIndexer();
        await block(by(SELLER, 'ISSUE|0|GIVE|1000|1000|0|given token|1000'), by(BUYER, 'ISSUE|0|PAYTOK|1000|1000|0|payment token|1000'));
        compareReads('getOrderInfoBatch', 'getOrderInfo');
        compareReads('getSwapInfoPage', 'getSwapInfo');
    });
    afterEach(async function () { if (indexer) await destroyIndexer(indexer); indexer = null; });
    after(async function () {
        if (process.env.TEST_DB_PASS === undefined) return;
        await destroyFileIndexers(__filename);
        await closeAll();
    });

    // Two offers, one of them edited twice, a list written and read, and the purchase.
    for (const kind of ['ORDER', 'SWAP']) {
        it(`${kind}: reads offers, edits and lists of the running block`, async function () {
            const next = (await last()) + 1, offer = (amount, lists) =>
                by(SELLER, `${kind}|0|BTC|GIVE|${amount}|0|BTC|PAYTOK|10|0|${SELLER}|${LATER}|${lists}|`);
            await block(
                by(SELLER, `LIST|0|2||${OTHER}`), by(SELLER, `LIST|0|2||${BUYER}|${OTHER}`),
                offer(20, '|'), offer(20, `|${next}`),
                by(SELLER, `${kind}|2|${next + 3}|${LATER + 600}|${next + 1}||`),
                by(SELLER, `${kind}|2|${next + 2}|${LATER + 1200}|${next}||`),
                by(BUYER, `${kind}|0|BTC|PAYTOK|10|0|BTC|GIVE|20|0|${BUYER}|${LATER}|||`));
            const offers = await indexerQuery(`SELECT o.action_index, s.status FROM ${kind.toLowerCase()}s o
                JOIN index_statuses s ON s.id = o.status_id ORDER BY o.action_index`);
            assert.deepStrictEqual(offers.map(r => [Number(r.action_index), r.status]),
                [[next + 2, 'valid'], [next + 3, 'valid'], [next + 6, 'valid']]);
            assert.ok(compared.includes(next + 3), `compared ${compared}`);
            for (const address of [SELLER, BUYER, OTHER])
                for (const list of [next, next + 1])
                    assert.strictEqual(await indexer.indexerDb.hasListItemId(list, height, await indexer.indexerDb.getAddressId(address)),
                        (await indexer.indexerDb.getList(list, height)).includes(address));
            await assertBalance(indexerQuery, BUYER, 'GIVE', '20');
            await assertBalance(indexerQuery, SELLER, 'PAYTOK', '10');
            await assertHashChain(indexerQuery);
        });
    }
});
