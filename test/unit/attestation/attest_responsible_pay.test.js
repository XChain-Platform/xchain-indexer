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
// Two indexers settling one fulfilled ATTEST from different hub signer subsets pay the
// same validators at and above the responsible-pay height, and keep the old split below it.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const crypto = require('crypto');
const sinon  = require('sinon');

const { createMockIndexer, createBaseData } = require('../../fixtures/mocks');

const Attest = require('../../../src/actions/attest/index.js');
const swq    = require('../../../src/consensus/stake_weighted_quorum.js');
const gateRegistry = require('../../../src/consensus/gate_registry');

const PAY_KEY = 'attest_responsible_pay_activation.ATTEST_RESPONSIBLE_PAY_ACTIVATION';
const ZERO_CONF_KEY = 'attest_zero_conf_activation.ATTEST_ZERO_CONF_ACTIVATION';
const REQ_ID = 'e'.repeat(64);
const KEYS = ['a', 'b', 'c', 'd'].map(c => c.repeat(64));
const TESTNET_PAY = 166300;

// The four keys in responsible-set rank order, SHA256(request_id || pubkey) ascending.
const RANKED = KEYS.slice().sort((x, y) => {
    let hx = crypto.createHash('sha256').update(REQ_ID).update(x).digest('hex');
    let hy = crypto.createHash('sha256').update(REQ_ID).update(y).digest('hex');
    return hx < hy ? -1 : 1;
});

// Two valid hub rows for one request: neither signer trio contains the other.
const FIRST_HUB  = [RANKED[0], RANKED[1], RANKED[2]];
const SECOND_HUB = [RANKED[1], RANKED[3], RANKED[0]];

function makeRequest(blockIndex) {
    return {
        request_id: REQ_ID, provider_id: 'http_get', request_status: 'pending',
        block_index: blockIndex, deadline_block: blockIndex + 100, redundancy: 3,
        action_index: 42, fee_amount: '6.00000000', fee_payer: 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH',
        contract_index: 5,
    };
}

// One indexer: its own mock database and handler, the legacy count-based set over four keys.
function makeIndexer(network) {
    let indexer = createMockIndexer();
    indexer.indexerDb.createValidatorReward     = sinon.stub().resolves(true);
    indexer.indexerDb.getTokenDecimalPrecision  = sinon.stub().resolves(8);
    indexer.indexerDb.getTickerId               = sinon.stub().resolves(1);
    indexer.indexerDb.getValidatorsByCapability = sinon.stub().resolves(KEYS.map(pubkey => ({ pubkey })));
    indexer.util.resetLists();
    let handler = new Attest({
        config: { ...indexer.config, NETWORK: network, COIN: 'BTC' },
        util: indexer.util, mapper: indexer.mapper, decoderDb: indexer.decoderDb, indexerDb: indexer.indexerDb,
        actionExecute: { parse: sinon.stub().resolves() },
        protocolChanges: { isDefined: sinon.stub().returns(true), isEnabled: sinon.stub().resolves(true) },
    });
    return { indexer, handler };
}

// Settles the request on one indexer from one hub's signer list and returns what it wrote.
async function settleFrom(network, requestBlock, signers) {
    let { indexer, handler } = makeIndexer(network);
    let sigs = JSON.stringify(signers.map((pubkey, i) => ({ pubkey, sig: String(i + 1).repeat(128) })));
    let data = createBaseData({ ACTION: 'ATTEST', FORMAT: 1, BLOCK_INDEX: requestBlock + 5,
        ACTION_INDEX: 60, BLOCK_TIME: 1700000000, VALIDATOR_SIGNATURES: sigs });
    await handler.settleRequestFee(makeRequest(requestBlock), data, 'fulfilled');
    let rewards = indexer.indexerDb.createValidatorReward.getCalls()
        .filter(c => c.args[2] === 'attest_fee').map(c => [c.args[0], String(c.args[3])]);
    let credits = indexer.indexerDb.createCredit.getCalls().map(c => c.args.map(String));
    let digest = crypto.createHash('sha256').update(JSON.stringify(rewards)).digest('hex');
    return { rewards, credits, digest };
}

describe('ATTEST fee settle: the pay set does not follow hub delivery @regression @tier3', function () {
    beforeEach(function () { sinon.stub(swq, 'isStakeWeightedQuorumActive').returns(false); });
    afterEach(function () { sinon.restore(); });

    it('arms mainnet at the 1.0.2 heights, testnet per chain at TN2 and regtest at genesis', function () {
        let row = gateRegistry.get(PAY_KEY);
        assert.deepStrictEqual([row.mainnet, row['BTC:mainnet'], row['LTC:mainnet'], row['DOGE:mainnet']],
            [981500, 981500, 3235500, 6512500]);
        assert.deepStrictEqual([row['BTC:testnet'], row['LTC:testnet'], row['DOGE:testnet']],
            [166300, 5162100, 68166900]);
        assert.strictEqual(gateRegistry.activeAt(PAY_KEY, 'testnet', null, 999999999, null), false,
            'bare testnet stays unarmed: every reader passes its coin');
        assert.strictEqual(row.regtest, 0);
    });

    it('regtest: two indexers given opposite hub signer trios write identical reward rows', async function () {
        let one = await settleFrom('regtest', 100, FIRST_HUB);
        let two = await settleFrom('regtest', 100, SECOND_HUB);
        assert.deepStrictEqual(one.rewards, two.rewards);
        assert.strictEqual(one.digest, two.digest);
        assert.deepStrictEqual(one.credits, two.credits);
        assert.deepStrictEqual(one.rewards.map(r => r[0]), RANKED,
            'the widened responsible set is paid in rank order, each signer included');
        assert.ok(one.rewards.every(r => r[1] === '1.5'), 'the 6 escrow splits four ways');
    });

    it('testnet at the TN2 height: identical reward rows from opposite hub trios', async function () {
        let one = await settleFrom('testnet', TESTNET_PAY, FIRST_HUB);
        let two = await settleFrom('testnet', TESTNET_PAY, SECOND_HUB);
        assert.strictEqual(one.digest, two.digest);
        assert.deepStrictEqual(one.rewards.map(r => r[0]), RANKED);
    });

    it('testnet one block below TN2: the old signer split stands, so the two trios still differ', async function () {
        let below = TESTNET_PAY - 1;
        assert.ok(gateRegistry.activeAt(ZERO_CONF_KEY, 'testnet', null, below, null),
            'fixture guard: the height is above the zero-conf flip, where signers are paid');
        let one = await settleFrom('testnet', below, FIRST_HUB);
        let two = await settleFrom('testnet', below, SECOND_HUB);
        assert.deepStrictEqual(one.rewards.map(r => r[0]), FIRST_HUB.slice().sort());
        assert.deepStrictEqual(two.rewards.map(r => r[0]), SECOND_HUB.slice().sort());
        assert.ok(one.rewards.every(r => r[1] === '2'), 'the old split pays each signer a third');
        assert.notStrictEqual(one.digest, two.digest);
    });
});
