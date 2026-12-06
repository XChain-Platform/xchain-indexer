'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC, https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const { createBaseData, createTokenInfo } = require('../../../../fixtures/mocks');
const gateRegistry = require('../../../../../src/consensus/gate_registry');
const { UNARMED } = require('../../../../../src/protocol_changes/core.js');
const { SOURCE, HOLDER1, useDividendHarness } = require('./helpers/dividend_harness.js');

const KEY = 'rejected_holder_scan_activation.REJECTED_HOLDER_SCAN_ACTIVATION';

let indexer, handler;
const bind = (h) => { ({ indexer, handler } = h); };

function setupDividend(network, balances, tokenInfo = true) {
    indexer.config.NETWORK = network;
    indexer.config.COIN = 'BTC';
    indexer.indexerDb.getTokenInfo.withArgs('TEST').resolves(tokenInfo ?
        createTokenInfo({ TICK: 'TEST', TICK_ID: 1, DECIMALS: 0 }) : null);
    indexer.indexerDb.getTokenInfo.withArgs('DIVTOK').resolves(
        createTokenInfo({ TICK: 'DIVTOK', TICK_ID: 2, DECIMALS: 0, ALLOW_LIST: null, BLOCK_LIST: null }));
    indexer.indexerDb.getAddressBalances.resolves(balances);
    indexer.indexerDb.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
    indexer.indexerDb.getHolders.resolves({ [HOLDER1]: '10' });
    indexer.indexerDb.getList.resolves([]);
    indexer.indexerDb.isActionAllowed.resolves(true);
}

async function runDividend() {
    const data = createBaseData({ ACTION: 'DIVIDEND', FORMAT: 0, SOURCE, BLOCK_INDEX: 100 });
    await handler.parse(['0', 'TEST', 'DIVTOK', '1', null], data, null);
    return data;
}

describe('DIVIDEND rejected holder scan activation @regression @tier1', function () {
    useDividendHarness(bind);

    it('rejects an unfunded source without reading holders on regtest', async function () {
        setupDividend('regtest', {});
        const data = await runDividend();
        assert.strictEqual(data.STATUS, 'invalid: insufficient funds (TICK)');
        assert.strictEqual(indexer.indexerDb.getHolders.callCount, 0);
    });

    it('skips holders when token validation already rejected the action', async function () {
        setupDividend('regtest', {}, false);
        const data = await runDividend();
        assert.strictEqual(data.STATUS, 'invalid: TICK (unknown)');
        assert.strictEqual(indexer.indexerDb.getHolders.callCount, 0);
    });

    it('preserves the holder read below the BTC testnet activation', async function () {
        setupDividend('testnet', {});
        const data = await runDividend();
        assert.strictEqual(data.STATUS, 'invalid: insufficient funds (TICK)');
        assert.strictEqual(indexer.indexerDb.getHolders.callCount, 1);
    });

    it('enables mainnet and regtest from genesis and testnet per chain', function () {
        assert.deepStrictEqual(gateRegistry.get(KEY), {
            mainnet: 0,
            'BTC:testnet': 165450,
            'LTC:testnet': 5155700,
            'DOGE:testnet': 68153400,
            testnet: UNARMED,
            regtest: 0,
        });
        assert.strictEqual(gateRegistry.activeAt(KEY, 'mainnet', 'BTC', 100, null), true);
        assert.strictEqual(gateRegistry.activeAt(KEY, 'testnet', 'BTC', 100, null), false);
        assert.strictEqual(gateRegistry.activeAt(KEY, 'testnet', 'BTC', 165450, null), true);
        assert.strictEqual(gateRegistry.activeAt(KEY, 'regtest', 'BTC', 0, null), true);
    });
});

