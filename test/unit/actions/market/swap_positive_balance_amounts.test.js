'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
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
const ProtocolChanges = require('../../../../src/protocol_changes.js');
const validation = require('../../../../src/actions/swap/validate.js');
const matchMethods = require('../../../../src/actions/swap_match/match.js');
const { createMockIndexer, createTokenInfo } = require('../../../fixtures/mocks.js');
const { stubGate } = require('../../../helpers/gate_modules.js');

const GATE = 'swap_positive_balance_amounts_activation.SWAP_POSITIVE_BALANCE_AMOUNTS_ACTIVATION';
const PAYOUT_GATE = 'order_swap_payout_policy_activation.ORDER_SWAP_PAYOUT_POLICY_PER_TOKEN';
const SOURCE_GATE = 'market_list_source_activation.MARKET_LIST_SOURCE_ACTIVATION';
const EMPTY_LIST_GATE = 'empty_allow_list_denies_activation.EMPTY_ALLOW_LIST_DENIES';
const SAME_TOKEN_GATE = 'same_token_offer_refusal_activation.SAME_TOKEN_OFFER_REFUSAL_ACTIVATION';
const HOLDER_GATE = 'ownership_escrow_holder_activation.OWNERSHIP_ESCROW_HOLDER_ACTIVATION';
const VERDICT = 'invalid: GET_AMOUNT (must be positive)';

function validateGetAmount(getAmount, blockIndex, options = {}){
    const indexer = createMockIndexer();
    const data = {
        GIVE_AMOUNT: '10', GET_AMOUNT: getAmount, GET_COIN: options.getCoin || 'BTC',
        GET_ADDRESS: options.getAddress || null, EXPIRATION: null,
        BLOCK_INDEX: blockIndex, BLOCK_TIME: 1700000000,
    };
    const st = {
        format: 0, data, error: null, isCrossChain: Boolean(options.isCrossChain),
        isOwnershipGet: Boolean(options.isOwnershipGet),
        giveTokenInfo: createTokenInfo({ DECIMALS: 0 }),
        getTokenInfo: options.isCrossChain ? false : createTokenInfo({ DECIMALS: 0 }),
    };
    validation.validateFormats({ config: indexer.config, util: indexer.util }, st);
    return st.error;
}

function offer(overrides = {}){
    return {
        ACTION_INDEX: 10, SOURCE: 'maker',
        GIVE_COIN: 'BTC', GIVE_TICK: 'A', GIVE_AMOUNT: '10', GIVE_OWNERSHIP: 0,
        GET_COIN: 'BTC', GET_TICK: 'B', GET_AMOUNT: '5', GET_OWNERSHIP: 0,
        GET_ADDRESS: 'maker', ALLOW_LIST: null, BLOCK_LIST: null,
        ...overrides,
    };
}

function candidate(overrides = {}){
    return offer({
        ACTION_INDEX: 20, SOURCE: 'taker',
        GIVE_TICK: 'B', GIVE_AMOUNT: '5',
        GET_TICK: 'A', GET_AMOUNT: '10', GET_ADDRESS: 'taker',
        ...overrides,
    });
}

async function selectMatch(blockIndex, origin, match){
    const indexer = createMockIndexer();
    indexer.indexerDb.getTokenInfo.callsFake(async tick =>
        createTokenInfo({ TICK: tick, TICK_ID: tick === 'A' ? 1 : 2, ALLOW_LIST: null, BLOCK_LIST: null }));
    const handler = {
        config: indexer.config,
        util: indexer.util,
        indexerDb: indexer.indexerDb,
        loadSwapLists: matchMethods.loadSwapLists,
    };
    return matchMethods.findSwapMatch.call(handler,
        { BLOCK_INDEX: blockIndex }, { BLOCK_INDEX: blockIndex, ACTION_INDEX: 99 }, origin, [match]);
}

describe('SWAP positive balance amounts gate row @regression @tier1', function () {
    it('uses the v1.0.13 public heights and is active from regtest genesis', function () {
        const row = ProtocolChanges.get(GATE);
        const heights = {
            mainnet: { BTC: 982272, LTC: 3238988, DOGE: 6520420 },
            testnet: { BTC: 169121, LTC: 5206175, DOGE: 68219171 },
        };
        for(const [network, coins] of Object.entries(heights)){
            assert.strictEqual(row[network], ProtocolChanges.UNARMED);
            for(const [coin, height] of Object.entries(coins)){
                assert.strictEqual(row[coin + ':' + network], height);
                assert.strictEqual(ProtocolChanges.activeAt(GATE, network, coin, height - 1, null), false);
                assert.strictEqual(ProtocolChanges.activeAt(GATE, network, coin, height, null), true);
            }
        }
        assert.strictEqual(row.regtest, 0);
        assert.strictEqual(ProtocolChanges.activeAt(GATE, 'mainnet', 'BTC', 0, null), false);
        assert.strictEqual(ProtocolChanges.activeAt(GATE, 'testnet', 'BTC', 0, null), false);
        assert.strictEqual(ProtocolChanges.activeAt(GATE, 'regtest', 'BTC', 0, null), true);
    });
});

describe('SWAP positive balance amount creation rule @regression @tier1', function () {
    beforeEach(function () {
        stubGate(sinon, GATE, false).callsFake((_key, _network, _coin, height) => Number(height) >= 100);
    });

    afterEach(function () { sinon.restore(); });

    it('keeps empty and zero balance asks unchanged below activation', function () {
        assert.strictEqual(validateGetAmount(null, 99), null);
        assert.strictEqual(validateGetAmount('0', 99), null);
    });

    it('refuses empty and zero balance asks at activation', function () {
        assert.strictEqual(validateGetAmount(null, 100), VERDICT);
        assert.strictEqual(validateGetAmount('0', 100), VERDICT);
        assert.strictEqual(validateGetAmount('1', 100), null);
    });

    it('preserves empty ownership asks and leaves cross-chain asks to the hub', function () {
        assert.strictEqual(validateGetAmount(null, 100, { isOwnershipGet: true }), null);
        assert.strictEqual(validateGetAmount(null, 100, { isCrossChain: true, getCoin: 'LTC' }), 'invalid: GET_ADDRESS');
    });
});

describe('SWAP positive balance amount match rule @regression @tier1', function () {
    beforeEach(function () {
        stubGate(sinon, GATE, false).callsFake((_key, _network, _coin, height) => Number(height) >= 100);
        for(const key of [PAYOUT_GATE, SOURCE_GATE, EMPTY_LIST_GATE, SAME_TOKEN_GATE, HOLDER_GATE])
            stubGate(sinon, key, false);
    });

    afterEach(function () { sinon.restore(); });

    it('keeps an empty mirrored pair matchable below activation and blocks it at activation', async function () {
        const origin = offer({ GET_AMOUNT: null });
        const match = candidate({ GIVE_AMOUNT: null });
        assert.strictEqual(await selectMatch(99, origin, match), match);
        assert.strictEqual(await selectMatch(100, origin, match), false);
    });

    it('blocks zero on either stored balance offer and keeps a priced pair matchable', async function () {
        assert.strictEqual(await selectMatch(100, offer({ GET_AMOUNT: '0' }), candidate({ GIVE_AMOUNT: '0' })), false);
        const match = candidate();
        assert.strictEqual(await selectMatch(100, offer(), match), match);
    });

    it('keeps mirrored ownership NULL sides matchable after activation', async function () {
        const origin = offer({ GET_AMOUNT: null, GET_OWNERSHIP: 1 });
        const match = candidate({ GIVE_AMOUNT: null, GIVE_OWNERSHIP: 1 });
        assert.strictEqual(await selectMatch(100, origin, match), match);
    });
});
