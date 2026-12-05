// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const { createBaseData, createTokenInfo } = require('../../../../fixtures/mocks');
const gateRegistry = require('../../../../../src/consensus/gate_registry');
const { freshAirdrop } = require('./helpers/airdrop_fixtures.js');

const GATE = 'airdrop_leg_cap_activation.AIRDROP_LEG_CAP_ACTIVATION';
const LIMIT = 'airdrop_leg_cap_activation.AIRDROP_MAX_LEGS';

function formatOneParams(legs){
    const params = ['1', '99'];
    for(let i = 0; i < legs; i++) params.push('TEST', '1');
    params.push(null);
    return params;
}

async function run(network, error = null){
    const { indexer, handler } = freshAirdrop();
    indexer.config.NETWORK = network;
    indexer.config.COIN = 'BTC';
    indexer.indexerDb.getTokenInfo.resolves(createTokenInfo({ TICK: 'TEST', TICK_ID: 1, DECIMALS: 0 }));
    indexer.indexerDb.getAddressBalances.resolves({ 1: '1000' });
    indexer.indexerDb.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
    indexer.indexerDb.getListType.resolves(1);
    indexer.indexerDb.getList.resolves(['TEST']);
    indexer.indexerDb.getHolders.resolves([]);
    indexer.indexerDb.isActionAllowed.resolves(true);
    const data = createBaseData({ ACTION: 'AIRDROP', FORMAT: 1, BLOCK_INDEX: 5 });
    await handler.parse(formatOneParams(11), data, error);
    return { indexer, data };
}

describe('AIRDROP handler leg cap @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('rejects over-limit wires once before any holder expansion', async function () {
        const { indexer, data } = await run('regtest');
        assert.strictEqual(data.STATUS, 'invalid: AIRDROP (too many legs)');
        assert.strictEqual(indexer.indexerDb.createAirdrop.callCount, 1);
        assert.strictEqual(indexer.indexerDb.getListType.callCount, 0);
        assert.strictEqual(indexer.indexerDb.getHolders.callCount, 0);
    });

    it('preserves the full loop below activation', async function () {
        const { indexer } = await run('testnet', 'invalid: prior check');
        assert.strictEqual(indexer.indexerDb.createAirdrop.callCount, 11);
    });

    it('publishes the armed network gate and a ten-leg limit', function () {
        const table = gateRegistry.get(GATE);
        assert.deepStrictEqual(table, {
            mainnet: 0,
            'BTC:testnet': 165210,
            'LTC:testnet': 5133800,
            'DOGE:testnet': 68146200,
            testnet: gateRegistry.UNARMED,
            regtest: 0,
        });
        assert.strictEqual(gateRegistry.get(LIMIT), 10);
    });
});
