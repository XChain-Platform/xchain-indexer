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
const { freshAirdrop } = require('./helpers/airdrop_fixtures.js');

const BUDGET_STATUS = 'invalid: LIST (too many ticks)';

function tickList(width){
    return Array.from({ length: width }, (_, i) => 'HELD' + i);
}

// FORMAT 1 wire: one LIST shared by `legs` TICK|AMOUNT pairs
function formatOneParams(legs){
    const params = ['1', '99'];
    for(let i = 0; i < legs; i++) params.push('TEST', '1');
    params.push(null);
    return params;
}

async function run(network, { legs, width }){
    const { indexer, handler } = freshAirdrop();
    indexer.config.NETWORK = network;
    indexer.config.COIN = 'BTC';
    indexer.indexerDb.getTokenInfo.resolves(createTokenInfo({ TICK: 'TEST', TICK_ID: 1, DECIMALS: 0 }));
    indexer.indexerDb.getAddressBalances.resolves({ 1: '1000' });
    indexer.indexerDb.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
    indexer.indexerDb.getListType.resolves(1);
    indexer.indexerDb.getList.resolves(tickList(width));
    indexer.indexerDb.getHolders.resolves({});
    indexer.indexerDb.isActionAllowed.resolves(true);
    // The handler reuses one data object per leg, so record each row's status as it is written
    const statuses = [];
    indexer.indexerDb.createAirdrop.callsFake((row) => { statuses.push(row.STATUS); });
    const data = createBaseData({ ACTION: 'AIRDROP', FORMAT: 1, BLOCK_INDEX: 5 });
    await handler.parse(formatOneParams(legs), data, null);
    return { indexer, data, statuses };
}

describe('AIRDROP handler holder-lookup budget @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('refuses a TICK LIST wider than the budget before any holder lookup', async function () {
        const { indexer, data } = await run('regtest', { legs: 1, width: 11 });
        assert.strictEqual(data.STATUS, BUDGET_STATUS);
        assert.strictEqual(indexer.indexerDb.getHolders.callCount, 0);
        assert.strictEqual(indexer.indexerDb.createAirdrop.callCount, 1);
    });

    it('expands a TICK LIST that fits the budget exactly', async function () {
        const { indexer, data } = await run('regtest', { legs: 1, width: 10 });
        assert.notStrictEqual(data.STATUS, BUDGET_STATUS);
        assert.strictEqual(indexer.indexerDb.getHolders.callCount, 10);
    });

    it('shares one budget across every leg of the action', async function () {
        const { indexer, data } = await run('regtest', { legs: 2, width: 6 });
        assert.strictEqual(indexer.indexerDb.getHolders.callCount, 6);
        assert.strictEqual(indexer.indexerDb.createAirdrop.callCount, 2);
        assert.strictEqual(data.STATUS, BUDGET_STATUS);
    });

    it('settles a leg the budget covers and refuses only the leg it cannot', async function () {
        const { statuses } = await run('regtest', { legs: 2, width: 6 });
        assert.deepStrictEqual(statuses, ['valid', BUDGET_STATUS]);
    });

    it('caps ten legs of a wide TICK LIST at ten holder lookups in total', async function () {
        const { indexer } = await run('regtest', { legs: 10, width: 500 });
        assert.strictEqual(indexer.indexerDb.getHolders.callCount, 0);
        assert.strictEqual(indexer.indexerDb.createAirdrop.callCount, 10);
    });

    it('keeps every holder lookup below activation', async function () {
        const { indexer } = await run('mainnet', { legs: 2, width: 11 });
        assert.strictEqual(indexer.indexerDb.getHolders.callCount, 22);
    });
});
