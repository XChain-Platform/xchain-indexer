// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createMockIndexer, createBaseData, createTokenInfo } = require('../../../../fixtures/mocks');
const { stubGate } = require('../../../../helpers/gate_modules.js');
const Swap_Match = require('../../../../../src/actions/swap_match/index.js');

const OWNER = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH';
const BUYER = 'mjrCrhL4qjKo1oGYJb78Lp8GoBiF6yFTZM';
const OWNERSHIP_GATE = 'ownership_escrow_holder_activation.OWNERSHIP_ESCROW_HOLDER_ACTIVATION';

function offerPair(){
    return [
        { ACTION_INDEX: 10, SOURCE: OWNER, SWAP_STATUS: 'open', GIVE_COIN: 'BTC',
            GIVE_TICK: 'OWN', GIVE_AMOUNT: '1', GIVE_OWNERSHIP: 1, GET_COIN: 'BTC',
            GET_TICK: 'PAY', GET_AMOUNT: '5', GET_ADDRESS: OWNER, ALLOW_LIST: null, BLOCK_LIST: null },
        { ACTION_INDEX: 20, SOURCE: BUYER, SWAP_STATUS: 'open', GIVE_COIN: 'BTC',
            GIVE_TICK: 'PAY', GIVE_AMOUNT: '5', GET_COIN: 'BTC', GET_TICK: 'OWN',
            GET_AMOUNT: '1', GET_OWNERSHIP: 1, GET_ADDRESS: BUYER, ALLOW_LIST: null, BLOCK_LIST: null },
    ];
}

function setup(){
    const indexer = createMockIndexer();
    const actions = { config: indexer.config, util: indexer.util, mapper: indexer.mapper,
        decoderDb: indexer.decoderDb, indexerDb: indexer.indexerDb,
        protocolChanges: { isDefined: sinon.stub().returns(true), isEnabled: sinon.stub().resolves(true) } };
    const handler = new Swap_Match(actions);
    const [origin, candidate] = offerPair();
    indexer.indexerDb.getSwapInfo.resolves(origin);
    indexer.indexerDb.findSwapMatches.resolves([candidate]);
    indexer.indexerDb.getTokenInfo.callsFake(async (tick) => createTokenInfo({ TICK: tick,
        TICK_ID: tick === 'OWN' ? 1 : 2, OWNER: tick === 'OWN' ? OWNER : BUYER,
        ALLOW_LIST: null, BLOCK_LIST: null }));
    return { indexer, handler };
}

describe('Swap_Match action handler @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    it('refuses an ownership match before booking when another offer holds the gate', async function () {
        const { indexer, handler } = setup();
        indexer.indexerDb.getTokenEscrow = sinon.stub().resolves(77);
        await handler.parse(null, createBaseData({ ACTION: 'SWAP_MATCH', BLOCK_INDEX: 200 }), null);
        sinon.assert.notCalled(indexer.indexerDb.createSwapMatch);
    });

    it('books an ownership match when the selling offer holds the gate and its seller owns the token', async function () {
        const { indexer, handler } = setup();
        indexer.indexerDb.getTokenEscrow = sinon.stub().resolves(10);
        await handler.parse(null, createBaseData({ ACTION: 'SWAP_MATCH', BLOCK_INDEX: 200 }), null);
        assert.strictEqual(indexer.indexerDb.createSwapMatch.callCount, 1);
        sinon.assert.calledWith(indexer.indexerDb.getTokenEscrow, 'OWN');
    });

    it('keeps legacy ownership matching below the holder activation', async function () {
        const { indexer, handler } = setup();
        stubGate(sinon, OWNERSHIP_GATE, false);
        indexer.indexerDb.getTokenEscrow = sinon.stub().resolves(77);
        await handler.parse(null, createBaseData({ ACTION: 'SWAP_MATCH', BLOCK_INDEX: 200 }), null);
        assert.strictEqual(indexer.indexerDb.createSwapMatch.callCount, 1);
        sinon.assert.notCalled(indexer.indexerDb.getTokenEscrow);
    });
});
