// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

/*
 * One SEND to several dispenser addresses, through whole blocks on a real MariaDB: every
 * paid dispenser gives for its own leg.
 * 
 * Self-skips when TEST_DB_PASS is unset, matching the other DB-backed files here.
 * Run it with bin/run-db-tiers.sh.
 */

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const { indexerQuery, createDatabases, createDecoderSchema, closeAll } = require('../../setup/db-connection');
const { destroyIndexer, destroyFileIndexers } = require('../../setup/indexer-launcher');
const { assertBalance, assertHashChain } = require('../../setup/assertion-helpers');
const { assertStateInvariants } = require('../../setup/state-invariants');
const { A, B, BUYER, by, timeAt, sell, pay, given, dispenserOf, startLegsAt, openMarket } = require('../../setup/send_legs_market');

const READ_TABLES = ['sends', 'actions', 'transactions', 'dispensers', 'dispenser_statuses',
    'index_statuses', 'index_addresses', 'index_tickers', 'index_coins'];
const ORACLE = 'mpAEYsk8fhxph1f8P9k7nYxfixstUr6LV9';

let market;
const block = (...txs) => market.block(...txs);

// Shared hooks: skip without a database, a fresh market per test, one clean shutdown.
function useMarket(ctx){
    ctx.timeout(300000);
    before(async function () {
        if (process.env.TEST_DB_PASS === undefined) return this.skip();
        require('xchain-vm');
        await createDatabases(__filename);
        await createDecoderSchema();
    });
    beforeEach(async function () { market = await openMarket(); });
    afterEach(async function () {
        sinon.restore();
        if (market) await destroyIndexer(market.indexer);
        market = null;
    });
}
// The ledger still balances once the next block has run.
async function settled(){
    await block();
    await assertStateInvariants(indexerQuery);
    await assertHashChain(indexerQuery);
}
after(async function () {
    if (process.env.TEST_DB_PASS === undefined) return;
    await destroyFileIndexers(__filename);
    await closeAll();
});

describe('one SEND to several dispensers: each leg @integration', function () {
    useMarket(this);

    for (const [form, wire] of [
        ['format 1', 'SEND|1|PAYTOK|1|' + B + '|2|' + A + '|'],
        ['format 2', 'SEND|2|PAYTOK|1|' + B + '|PAYTOK|2|' + A + '|'],
        ['format 3', 'SEND|3|PAYTOK|1|' + B + '|x|PAYTOK|2|' + A + '|y'],
    ]) it('settles every leg in wire order: ' + form, async function () {
        await block(sell(A, 'GIVEA', 'PAYTOK'), sell(B, 'GIVEB', 'PAYTOK'));
        await block(by(BUYER, wire));
        assert.deepStrictEqual(await given(), ['10 GIVEB', '20 GIVEA']);
        await assertBalance(indexerQuery, BUYER, 'PAYTOK', '997');
        await settled();
    });

    it('settles two tokens sent to two dispensers at one address', async function () {
        await block(sell(A, 'GIVEA', 'PAYTOK'), sell(A, 'GIVEC', 'PAYTWO'));
        await block(by(BUYER, 'SEND|2|PAYTOK|1|' + A + '|PAYTWO|1|' + A + '|'));
        assert.deepStrictEqual(await given(), ['10 GIVEA', '10 GIVEC']);
        await settled();
    });

    it('spends one leg once when two dispensers share its address and token', async function () {
        await block(sell(A, 'GIVEA', 'PAYTOK', { escrow: 20 }), sell(A, 'GIVEC', 'PAYTOK'), sell(B, 'GIVEB', 'PAYTOK'));
        await block(pay([3, A], [1, B]));
        assert.deepStrictEqual(await given(), ['20 GIVEA', '10 GIVEC', '10 GIVEB']);
        await settled();
    });

    it('joins two legs to one address into one payment', async function () {
        await block(sell(A, 'GIVEA', 'PAYTOK', { price: 2 }), sell(B, 'GIVEB', 'PAYTOK'));
        await block(pay([1, A], [1, B], [1, A]));
        assert.deepStrictEqual(await given(), ['10 GIVEA', '10 GIVEB']);
        await settled();
    });

    it('rounds each leg down by itself and never adds legs of two sellers', async function () {
        await block(sell(A, 'GIVEA', 'PAYTOK', { price: '0.3' }), sell(B, 'GIVEB', 'PAYTOK'));
        await block(pay(['1.00', A], ['0.99', B]));
        assert.deepStrictEqual(await given(), ['30 GIVEA']);
        await block(pay(['0.29', A], ['10', B]));
        assert.deepStrictEqual(await given(), ['30 GIVEA', '100 GIVEB']);
        await assertBalance(indexerQuery, A, 'PAYTOK', '1.29');
        await assertBalance(indexerQuery, B, 'PAYTOK', '10.99');
        await settled();
    });
});

describe('one SEND to several dispensers: a seller that cannot give @integration', function () {
    useMarket(this);

    it('serves the open seller beside one sold out by an earlier payment or this block', async function () {
        await block(sell(A, 'GIVEA', 'PAYTOK', { escrow: 20 }), sell(B, 'GIVEB', 'PAYTOK'));
        await block(pay([5, A], [1, B]), pay([1, A], [1, B]));
        assert.deepStrictEqual(await given(), ['20 GIVEA', '10 GIVEB', '10 GIVEB']);
        assert.strictEqual((await dispenserOf('GIVEA')).status, 'empty');
        await block(pay([1, A], [1, B]));
        assert.deepStrictEqual(await given(), ['20 GIVEA', '10 GIVEB', '10 GIVEB', '10 GIVEB']);
        await assertBalance(indexerQuery, A, 'PAYTOK', '7');
        await settled();
    });

    it('serves the open seller beside a cancelled one', async function () {
        await block(sell(A, 'GIVEA', 'PAYTOK'), sell(B, 'GIVEB', 'PAYTOK'));
        await block(by(A, 'DISPENSER|1|' + (await dispenserOf('GIVEA')).index + '|'));
        for (let i = 0; i < 12 && (await dispenserOf('GIVEA')).status !== 'cancelled'; i++) await block();
        assert.strictEqual((await dispenserOf('GIVEA')).status, 'cancelled');
        await block(pay([1, A], [1, B]));
        assert.deepStrictEqual(await given(), ['10 GIVEB']);
        await settled();
    });

    it('serves the open seller beside an expired one', async function () {
        await block(sell(A, 'GIVEA', 'PAYTOK', { expires: timeAt(market.height + 3) }), sell(B, 'GIVEB', 'PAYTOK'));
        for (let i = 0; i < 4; i++) await block();
        assert.strictEqual((await dispenserOf('GIVEA')).status, 'expired');
        await block(pay([1, A], [1, B]));
        assert.deepStrictEqual(await given(), ['10 GIVEB']);
        await settled();
    });

    it('sells what a refill added earlier in the same block', async function () {
        await block(sell(A, 'GIVEA', 'PAYTOK', { escrow: 20 }), sell(B, 'GIVEB', 'PAYTOK', { escrow: 20 }));
        const index = (await dispenserOf('GIVEB')).index;
        await block(by(B, 'DISPENSER|2|' + index + '|30||||'), pay([4, A], [4, B]));
        assert.deepStrictEqual(await given(), ['20 GIVEA', '40 GIVEB']);
        assert.strictEqual((await dispenserOf('GIVEB')).status, 'open');
        await settled();
    });
});

describe('one SEND to several dispensers: oracle price and BATCH @integration', function () {
    useMarket(this);

    it('prices an oracle dispenser and a fixed price dispenser from their own legs', async function () {
        const at = timeAt(market.height);
        await indexerQuery(`INSERT INTO oracle_prices (source_address, source_chain, coin, tick, fiat, value, fee,
            block_time, effective_at, action_index) VALUES (?, 'BTC', 'BTC', 'GIVEA', 'USD', '5', '0', ?, ?, 1)`, [ORACLE, at, at]);
        await indexerQuery(`INSERT INTO price_snapshots (round_number, coin_pair, price, reference_block, block_timestamp,
            validator_count, consensus_proof, status, batch_block_time) VALUES (1, 'BTC/USD', '10', ?, ?, 5, '[]', 'finalized', ?)`,
        [market.height, at, at]);
        await block(sell(A, 'GIVEA', 'PAYTOK', { each: 2, fiat: 'USD||' + ORACLE + '|' }), sell(B, 'GIVEB', 'PAYTOK'));
        // 3 paid x 10 USD / 5 USD = 6 tokens, three fills of 2.
        await block(pay([3, A], [1, B]));
        assert.deepStrictEqual(await given(), ['6 GIVEA', '10 GIVEB']);
        await settled();
    });

    it('serves every leg of every SEND inside one BATCH', async function () {
        await block(sell(A, 'GIVEA', 'PAYTOK'), sell(B, 'GIVEB', 'PAYTOK'));
        await block(by(BUYER, 'BATCH|0|' + pay([1, B], [2, A]).data + ';' + pay([3, A], [1, B]).data));
        assert.deepStrictEqual(await given(), ['10 GIVEB', '20 GIVEA', '30 GIVEA', '10 GIVEB']);
        await assertBalance(indexerQuery, BUYER, 'PAYTOK', '993');
        await settled();
    });

    it('keeps the earlier settlement rule below the activation', async function () {
        startLegsAt(Infinity);
        await block(sell(A, 'GIVEA', 'PAYTOK'), sell(B, 'GIVEB', 'PAYTOK'));
        await block(pay([1, B], [1, A]));
        assert.strictEqual((await given()).length, 1);
        await assertBalance(indexerQuery, A, 'PAYTOK', '1');
        await assertBalance(indexerQuery, B, 'PAYTOK', '1');
        await settled();
    });
});
