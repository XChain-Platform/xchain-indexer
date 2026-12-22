// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData } = require('../../../../fixtures/mocks');
const {
    OWNER, HOLDER1, makeTokenInfo, makeCallbackTokenInfo, freshCallback,
} = require('./helpers/callback_fixtures.js');

let indexer, handler;

function freshHandler(){
    ({ indexer, handler } = freshCallback());
}

function setup(network, sourceAllowed){
    handler.config = Object.assign({}, indexer.config, { NETWORK: network, COIN: 'BTC' });
    indexer.indexerDb.getTokenInfo.withArgs('TEST').resolves(makeTokenInfo());
    indexer.indexerDb.getTokenInfo.withArgs('CBTEST').resolves(makeCallbackTokenInfo());
    indexer.indexerDb.getAddressBalances.resolves({ 1: '1', 2: '100' });
    indexer.indexerDb.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
    indexer.indexerDb.getHolders.resolves({ [HOLDER1]: '10' });
    indexer.indexerDb.getList.resolves([]);
    indexer.indexerDb.isActionAllowed.callsFake(async (address, tick) =>
        !(address === OWNER && tick === 'CBTEST') || sourceAllowed);
}

async function runCallback(){
    const data = createBaseData({
        ACTION: 'CALLBACK', FORMAT: 0, SOURCE: OWNER, COIN: 'BTC', BLOCK_INDEX: 100,
    });
    await handler.parse(['0', 'TEST', null], data, null);
    return data;
}

describe('Callback source list policy @regression @tier3', function () {
    beforeEach(freshHandler);
    afterEach(() => sinon.restore());

    it('rejects a blocked payout source after the gate', async function () {
        setup('regtest', false);
        const data = await runCallback();
        assert.strictEqual(data['STATUS'], 'invalid: SOURCE (not authorized)');
        assert.ok(indexer.indexerDb.isActionAllowed.calledWith(OWNER, 'CBTEST', 100));
        assert.ok(indexer.indexerDb.createDebit.notCalled);
    });

    it('keeps legacy payout behavior below the unarmed public-network gate', async function () {
        setup('mainnet', false);
        const data = await runCallback();
        assert.strictEqual(data['STATUS'], 'valid');
        assert.ok(!indexer.indexerDb.isActionAllowed.calledWith(OWNER, 'CBTEST', 100));
    });

    it('keeps an authorized payout source valid after the gate', async function () {
        setup('regtest', true);
        const data = await runCallback();
        assert.strictEqual(data['STATUS'], 'valid');
    });
});
