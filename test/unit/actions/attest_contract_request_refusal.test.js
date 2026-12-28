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
const crypto = require('crypto');
const sinon = require('sinon');

const registry = require('../../../src/consensus/gate_registry.js');
const rules = require('../../../src/consensus_rules_digest.js');
const { createBaseData } = require('../../fixtures/mocks.js');
const {
    PUBKEY_A, SIG_A, REQ_ID, b64, originRequestRow, setupRelay,
} = require('./attest_relay.test/helpers/relay_fixture.js');

const REFUSAL_KEY = 'attest_contract_request_refusal_activation.ATTEST_CONTRACT_REQUEST_REFUSAL_ACTIVATION';
const RELEASE_HEIGHTS = Object.freeze({
    mainnet: Object.freeze({ BTC: 982272, LTC: 3238988, DOGE: 6520420 }),
    testnet: Object.freeze({ BTC: 169121, LTC: 5206175, DOGE: 68219171 }),
});

function v0Emission(indexer, coin, network, height, nonce) {
    const txHash = crypto.createHash('sha256').update(String(nonce)).digest('hex');
    const preimage = txHash + ':1::5:0';
    const requestId = crypto.createHash('sha256').update(preimage).digest('hex');
    indexer.config['COIN'] = coin;
    indexer.config['NETWORK'] = network;
    return {
        data: createBaseData({
            ACTION: 'ATTEST', FORMAT: 0, BLOCK_INDEX: height, TX_HASH: txHash,
            IS_EMISSION: true, EMITTER: 5, EMITTER_POSITION: 0, EMITTER_PATH: '',
            ROOT_ACTION_INDEX: 1, SOURCE: 'origin-addr',
        }),
        params: [0, requestId, 'http_get', 'fixture-payload', 'onResult', '[]', 1, 10],
    };
}

describe('ATTEST contract request refusal on non-home chains @regression @tier1', function () {
    let indexer;
    let handler;
    let refusalGate;

    beforeEach(function () {
        ({ indexer, handler, refusalGate } = setupRelay());
    });

    afterEach(function () {
        sinon.restore();
    });

    it('uses the release height on every public chain without joining the hub rules digest', async function () {
        refusalGate.restore();
        for (const [network, chains] of Object.entries(RELEASE_HEIGHTS)) {
            for (const [coin, height] of Object.entries(chains)) {
                assert.strictEqual(registry.activeAt(REFUSAL_KEY, network, coin, height - 1, null), false,
                    coin + ':' + network + ' moved below the release height');
                assert.strictEqual(registry.activeAt(REFUSAL_KEY, network, coin, height, null), true,
                    coin + ':' + network + ' did not start at the release height');
            }
        }
        assert.strictEqual(registry.activeAt(REFUSAL_KEY, 'regtest', 'DOGE', 0, null), true);
        assert.ok(!rules.knownGateKeys().includes(REFUSAL_KEY),
            'an indexer-only refusal must not change the rules digest hub 1.0.12 compares');

        const request = v0Emission(
            indexer, 'DOGE', 'mainnet', RELEASE_HEIGHTS.mainnet.DOGE, 'activation');
        await handler.parse(request.params, request.data, null);
        assert.strictEqual(request.data['STATUS'],
            'invalid: ATTEST contract requests are unavailable on this chain');
    });

    for (const network of Object.keys(RELEASE_HEIGHTS)) {
        for (const coin of ['DOGE', 'LTC']) {
            it('keeps ' + coin + ':' + network + ' pending below the height and refuses it from the height', async function () {
                refusalGate.restore();
                const height = RELEASE_HEIGHTS[network][coin];
                const before = v0Emission(indexer, coin, network, height - 1, coin + network + 'before');
                await handler.parse(before.params, before.data, null);
                assert.strictEqual(before.data['STATUS'], 'valid');
                assert.strictEqual(before.data['REQUEST_STATUS'], 'pending');

                const at = v0Emission(indexer, coin, network, height, coin + network + 'at');
                await handler.parse(at.params, at.data, null);
                assert.strictEqual(at.data['STATUS'], 'invalid: ATTEST contract requests are unavailable on this chain');
                assert.strictEqual(at.data['REQUEST_STATUS'], 'rejected');
                assert.strictEqual(at.data['ORIGIN_CHAIN'], null);
                assert.strictEqual(at.data['ORIGIN_ACTION_INDEX'], null);
            });
        }
    }

    it('is stateless across a rollback below the Dogecoin height and a replay above it', async function () {
        refusalGate.restore();
        const height = RELEASE_HEIGHTS.mainnet.DOGE;
        const statuses = [];
        for (const [offset, nonce] of [[0, 'first'], [-1, 'rollback'], [0, 'replay']]) {
            const request = v0Emission(indexer, 'DOGE', 'mainnet', height + offset, nonce);
            await handler.parse(request.params, request.data, null);
            statuses.push(request.data['REQUEST_STATUS']);
        }
        assert.deepStrictEqual(statuses, ['rejected', 'pending', 'rejected']);
    });

    it('refuses Dogecoin requests without changing Bitcoin requests or Dogecoin responses', async function () {
        refusalGate.returns(true);
        const dogeRequest = v0Emission(
            indexer, 'DOGE', 'mainnet', RELEASE_HEIGHTS.mainnet.DOGE, 'doge-contract');
        await handler.parse(dogeRequest.params, dogeRequest.data, null);
        assert.strictEqual(dogeRequest.data['STATUS'],
            'invalid: ATTEST contract requests are unavailable on this chain');
        assert.strictEqual(dogeRequest.data['REQUEST_STATUS'], 'rejected');

        const bitcoinRequest = v0Emission(
            indexer, 'BTC', 'mainnet', RELEASE_HEIGHTS.mainnet.BTC, 'bitcoin-contract');
        await handler.parse(bitcoinRequest.params, bitcoinRequest.data, null);
        assert.strictEqual(bitcoinRequest.data['STATUS'], 'valid');
        assert.strictEqual(bitcoinRequest.data['REQUEST_STATUS'], 'pending');

        indexer.config['COIN'] = 'DOGE';
        indexer.indexerDb.getAttestationRequestById.resolves(originRequestRow({
            block_index: RELEASE_HEIGHTS.mainnet.DOGE - 100,
            deadline_block: RELEASE_HEIGHTS.mainnet.DOGE + 100,
            origin_chain: null,
        }));
        const dogeResponse = createBaseData({
            ACTION: 'ATTEST', FORMAT: 1, BLOCK_INDEX: RELEASE_HEIGHTS.mainnet.DOGE,
        });
        await handler.parse(
            [1, REQ_ID, 'http_get', b64('ok body'), 'ok', '200', 1, PUBKEY_A, SIG_A],
            dogeResponse, null);

        assert.strictEqual(dogeResponse['STATUS'],
            'invalid: insufficient valid signatures (0/1)');
    });
});
