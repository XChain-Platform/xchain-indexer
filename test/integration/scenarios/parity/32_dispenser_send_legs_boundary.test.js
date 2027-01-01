// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

/*
 * The height from which one SEND serves every dispenser it pays: the blocks on both sides of
 * it, a reorg that crosses it, and a rebuild from the first block that reaches the same hashes.
 */

'use strict';

const assert = require('assert');
const sinon = require('sinon');
const { decoderQuery, indexerQuery, indexerBQuery, indexerDbNameB, createDatabases, createDecoderSchema,
    resetIndexerDbB, closeAll } = require('../../setup/db-connection');
const { initIndexer, processBlocks, destroyIndexer, destroyFileIndexers } = require('../../setup/indexer-launcher');
const { readHashChain, assertHashChainsEqual, assertIndexerDbsEquivalent } = require('../../setup/equivalence');
const { assertStateInvariants } = require('../../setup/state-invariants');
const { A, B, timeAt, sell, pay, given, dispenserOf, startLegsAt, openMarket } = require('../../setup/send_legs_market');

// Tokens are issued in block 100 and the dispensers open in 101, so 102 is the last block below.
const START = 103;
let market;

async function deleteDecoderBlocksFrom(height){
    await decoderQuery('DELETE FROM transaction_outputs WHERE tx_index IN ' +
        '(SELECT tx_index FROM transactions WHERE block_index >= ?)', [height]);
    await decoderQuery('DELETE FROM transactions WHERE block_index >= ?', [height]);
    await decoderQuery('DELETE FROM blocks WHERE block_index >= ?', [height]);
}

// Replace the blocks from `from` with `blocks` on the running node, as a reorg does.
async function reorg(from, blocks){
    const gone = [];
    for (let height = from; height <= market.height; height++) gone.push(height);
    await market.seeder.seedReorgEvent(gone);
    await deleteDecoderBlocksFrom(from);
    for (let i = 0; i < blocks.length; i++) await market.seeder.seedBlock(from + i, timeAt(from + i), blocks[i]);
    market.height = from + blocks.length - 1;
    assert.strictEqual(await processBlocks(market.indexer), blocks.length, 'the reorg re-applied its blocks');
}

// A second node reads the same decoder rows from the first block and must agree in full.
async function assertRebuildEqual(){
    await resetIndexerDbB();
    const second = await initIndexer({ indexerName: indexerDbNameB() });
    try { await processBlocks(second); } finally { await destroyIndexer(second); }
    const chain = await readHashChain(indexerQuery);
    assert.ok(chain.length >= 5, 'the hash chain holds the blocks of this test');
    assertHashChainsEqual(chain, await readHashChain(indexerBQuery), 'live', 'rebuilt');
    assert.deepStrictEqual(await given(indexerBQuery), await given());
    await assertIndexerDbsEquivalent(indexerQuery, indexerBQuery, { mode: 'content', labelA: 'live', labelB: 'rebuilt' });
    await assertStateInvariants(indexerQuery);
}

describe('32 - one SEND to several dispensers across its height @regression @tier3', function () {
    this.timeout(300000);

    before(async function () {
        process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
        process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';
        await createDatabases(__filename);
        await createDecoderSchema();
    });
    after(async function () { await destroyFileIndexers(__filename); await closeAll(); });
    beforeEach(async function () {
        startLegsAt(START);
        market = await openMarket();
        await market.block(sell(A, 'GIVEA', 'PAYTOK'), sell(B, 'GIVEB', 'PAYTOK'));
    });
    afterEach(async function () {
        sinon.restore();
        if (market) await destroyIndexer(market.indexer);
        market = null;
    });

    it('serves one dispenser in the last block below the height and every one from it', async function () {
        await market.block(pay([1, B], [1, A]));
        assert.strictEqual(market.height, START - 1);
        assert.strictEqual((await given()).length, 1);
        await market.block(pay([1, B], [1, A]));
        assert.deepStrictEqual((await given()).slice(1), ['10 GIVEB', '10 GIVEA']);
        await assertStateInvariants(indexerQuery);
    });

    it('re-applies the height after a reorg across it, and a rebuild agrees', async function () {
        await market.block(pay([1, A]));
        await market.block(pay([1, B], [2, A]));
        await market.block(pay([1, A], [1, B]));
        const live = ['10 GIVEA', '10 GIVEB', '20 GIVEA', '10 GIVEA', '10 GIVEB'];
        assert.deepStrictEqual(await given(), live);
        const before = await readHashChain(indexerQuery);
        await reorg(START - 1, [[pay([1, A])], [pay([1, B], [2, A])], [pay([1, A], [1, B])]]);
        assert.deepStrictEqual(await given(), live);
        assertHashChainsEqual(before, await readHashChain(indexerQuery), 'before the reorg', 'after the reorg');
        await assertRebuildEqual();
    });

    it('drops every dispense of a payment that the reorg removed', async function () {
        await market.block();
        await market.block(pay([10, B], [10, A]));
        assert.strictEqual((await dispenserOf('GIVEA')).status, 'empty');
        await reorg(START, [[], [pay([1, A], [3, B]), pay([1, B], [1, A])]]);
        assert.deepStrictEqual(await given(), ['10 GIVEA', '30 GIVEB', '10 GIVEB', '10 GIVEA']);
        assert.strictEqual((await dispenserOf('GIVEA')).status, 'open');
        await assertRebuildEqual();
    });
});
