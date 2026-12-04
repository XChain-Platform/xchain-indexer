'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC, https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData } = require('../../../../fixtures/mocks');
const {
    OWNER, OTHER, HOLDER1, makeTokenInfo, makeCallbackTokenInfo, freshCallback,
} = require('./helpers/callback_fixtures.js');

let indexer, handler;

function setupCallback(network) {
    ({ indexer, handler } = freshCallback());
    indexer.config.NETWORK = network;
    indexer.config.COIN = 'BTC';
    indexer.indexerDb.getTokenInfo.withArgs('TEST').resolves(makeTokenInfo({ OWNER }));
    indexer.indexerDb.getTokenInfo.withArgs('CBTEST').resolves(makeCallbackTokenInfo());
    indexer.indexerDb.getAddressBalances.resolves({ 1: '1', 2: '100' });
    indexer.indexerDb.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
    indexer.indexerDb.getHolders.resolves({ [HOLDER1]: '10' });
    indexer.indexerDb.getList.resolves([]);
    indexer.indexerDb.isActionAllowed.resolves(true);
}

async function runCallback() {
    const data = createBaseData({ ACTION: 'CALLBACK', FORMAT: 0, SOURCE: OTHER, BLOCK_INDEX: 100 });
    await handler.parse(['0', 'TEST', null], data, null);
    return data;
}

describe('CALLBACK rejected holder scan activation @regression @tier1', function () {
    afterEach(function () {
        sinon.restore();
    });

    it('rejects a non-owner without reading holders on regtest', async function () {
        setupCallback('regtest');
        const data = await runCallback();
        assert.strictEqual(data.STATUS, 'invalid: SOURCE (not authorized)');
        assert.strictEqual(indexer.indexerDb.getHolders.callCount, 0);
    });

    it('preserves the holder read while the gate is unarmed on mainnet', async function () {
        setupCallback('mainnet');
        const data = await runCallback();
        assert.strictEqual(data.STATUS, 'invalid: SOURCE (not authorized)');
        assert.strictEqual(indexer.indexerDb.getHolders.callCount, 1);
    });
});

