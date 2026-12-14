// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// PRICE v0 batch hub push (step 6) under the PRICE batch admission row.
// Part of the PRICE batch suite; see ../price_batch.test.js.

'use strict';

process.env.INDEXER_COIN    = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon  = require('sinon');

const gateRegistry = require('../../../../../src/consensus/gate_registry');
const {
    batchBody, uncompressedParams, v2Data, newPriceHandler, validBatchFor, usePriceBatchHarness,
} = require('./helpers/price_batch_harness.js');

const PUSH_ROW = 'price_batch_admission_activation.PRICE_BATCH_ADMISSION_ACTIVATION';
const COINS = ['BTC', 'LTC', 'DOGE'];
// A fixture activation height for the row.
const ROW_HEIGHT = 500;

let indexer, hubClient, capable;
const bind = (h) => { ({ indexer, capable, hubClient } = h); };

// Parse one valid batch on `coin` at `height` and report whether it reached the outbox.
async function enqueuedFrom(coin, height) {
    indexer.indexerDb.enqueueHubPushTx.resetHistory();
    indexer.config['COIN'] = coin;
    const data = v2Data({ COIN: coin, BLOCK_INDEX: height });
    await newPriceHandler(indexer, hubClient).parse(uncompressedParams(batchBody(validBatchFor(capable))), data, null);
    assert.strictEqual(data['STATUS'], 'valid', coin + ' at ' + height);
    return indexer.indexerDb.enqueueHubPushTx.called;
}

describe('Price v2 (PRICE batch) @regression @tier3', function () {
    usePriceBatchHarness(bind);

    describe('hub push admission (step 6)', function () {
        it('as committed on regtest, enqueues the batch from DOGE only', async function () {
            const enqueued = [];
            for (const coin of COINS) enqueued.push(await enqueuedFrom(coin, 100));
            assert.deepStrictEqual(enqueued, [false, false, true]);
        });

        it('enqueues from every coin below the row height and only from DOGE at it', async function () {
            const real = gateRegistry.activeAt;
            sinon.stub(gateRegistry, 'activeAt').callsFake((key, network, coin, height, time) =>
                (key === PUSH_ROW ? Number(height) >= ROW_HEIGHT : real(key, network, coin, height, time)));
            for (const coin of COINS) {
                assert.strictEqual(await enqueuedFrom(coin, ROW_HEIGHT - 1), true, coin + ' below the row');
                assert.strictEqual(await enqueuedFrom(coin, ROW_HEIGHT), coin === 'DOGE', coin + ' at the row');
            }
        });
    });
});
