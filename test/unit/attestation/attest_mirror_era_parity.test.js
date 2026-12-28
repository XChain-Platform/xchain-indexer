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
// THE MIRROR-ERA SEAM, SELECTOR AGAINST HANDLER.
//
// The applier pass picks requests in utility/attest_mirror/attest_mirror_select.js, and the ATTEST
// handler gates the same requests through isMirrorEraRequest in actions/attest/response.js.
// Both read the response-mirror row on the request's own block, but each spells the read
// out itself. If one side ever changes alone, the selector picks requests the applier then
// refuses (stranded until the deadline) or skips ones the chain path already treats as
// mirror-era. This file drives both through the REAL registry at and around each network's
// height and requires the same verdict.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const crypto = require('crypto');

const Utility = require('../../../src/utility.js');
const response = require('../../../src/actions/attest/response.js');
const gateRegistry = require('../../../src/consensus/gate_registry');
const RESPONSE_MIRROR_KEY = 'attest_response_mirror_activation.ATTEST_RESPONSE_MIRROR_ACTIVATION';
const CHAIN_RESPONSE_KEY = 'attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_ACTIVATION';
const CHAIN_RESPONSE_END_KEY = 'attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_END';

const REQ_ID = 'e'.repeat(64);
const BODY   = 'hello';

// The heights the selector and the handler are compared at, per network.
const CASES = {
    testnet: { mirror: 151324, chain: 166300,
        blocks: [151323, 151324, 166299, 166300, 166301, 169120, 169121, null] },
    regtest: { mirror: 0, chain: 0, blocks: [0, 1, null] },
    mainnet: { mirror: gateRegistry.get(RESPONSE_MIRROR_KEY).mainnet, chain: 9999999999,
        blocks: [0, 1, 982271, 982272, 1100000, null] },
};

function requestRow(blockIndex) {
    return {
        request_id:     REQ_ID,
        action_index:   1,
        provider_id:    'http_get',
        request_status: 'pending',
        deadline_block: 99999999,
        block_index:    blockIndex,
    };
}

function mirrorRow() {
    return {
        request_id:       REQ_ID,
        provider_id:      'http_get',
        status:           'ok',
        response_payload: BODY,
        response_hash:    crypto.createHash('sha256').update(Buffer.from(BODY, 'utf8')).digest('hex'),
        meta:             'm',
        effective_time:   1700000000,
        signer_pubkeys:   '[]',
        signatures:       '[]',
        widen:            0,
    };
}

// The handler's verdict: the seam method, called the way the ATTEST mixin calls it.
function handlerVerdict(network, blockIndex) {
    return response.isMirrorEraRequest.call({ config: { NETWORK: network, COIN: 'BTC' } }, requestRow(blockIndex));
}

function chainVerdict(network, blockIndex) {
    return response.chainEra.call({ config: { NETWORK: network, COIN: 'BTC' } }, requestRow(blockIndex));
}

// The selector's verdict: does the applier pass pick this request at a block far above it?
function selectorVerdict(util, network, blockIndex) {
    let picked = util.selectApplicableAttestationResponses(
        [mirrorRow()], [requestRow(blockIndex)], 99999998, 1700000100, network);
    return picked.length === 1;
}

describe('ATTEST mirror-era seam: selector and handler agree on every network', function () {
    let util;
    beforeEach(function () { util = new Utility(); });

    it('reads the activation heights this file was written against', function () {
        // If the operator re-arms a network these cases would silently test something else.
        let row = gateRegistry.get(RESPONSE_MIRROR_KEY);
        let chain = gateRegistry.get(CHAIN_RESPONSE_KEY);
        for (let [network, c] of Object.entries(CASES))
            assert.strictEqual(row[network], c.mirror, network + ' mirror height moved; update CASES');
        assert.strictEqual(chain['BTC:testnet'], CASES.testnet.chain);
        assert.strictEqual(chain.regtest, CASES.regtest.chain);
        assert.strictEqual(chain['BTC:mainnet'], CASES.mainnet.chain);
        assert.strictEqual(gateRegistry.get(CHAIN_RESPONSE_END_KEY)['BTC:testnet'], 169121);
    });

    it('never treats an off-BTC local request height as a BTC era height', function () {
        assert.strictEqual(response.chainEra.call(
            { config: { NETWORK: 'testnet', COIN: 'LTC' } }, requestRow(5000000)), false);
    });

    it('keeps ruled mainnet requests on the mirror path instead of waiting to expire', function () {
        for(const blockIndex of [982271, 982272, 1100000]){
            assert.strictEqual(chainVerdict('mainnet', blockIndex), false,
                'mainnet request ' + blockIndex + ' must not wait for an on-chain Bitcoin answer');
            assert.strictEqual(handlerVerdict('mainnet', blockIndex), true,
                'mainnet request ' + blockIndex + ' must remain mirror-era');
            assert.strictEqual(selectorVerdict(new Utility(), 'mainnet', blockIndex), true,
                'mainnet request ' + blockIndex + ' must select its mirrored answer before expiry');
        }
    });

    for (let [network, c] of Object.entries(CASES)) {
        it('gives the same verdict on ' + network + ' at ' + JSON.stringify(c.blocks), function () {
            let seen = [];
            for (let blockIndex of c.blocks) {
                let h = handlerVerdict(network, blockIndex);
                let s = selectorVerdict(util, network, blockIndex);
                let cEra = chainVerdict(network, blockIndex);
                assert.strictEqual(s, h, network + ' block ' + JSON.stringify(blockIndex) +
                    ': selector ' + s + ' but isMirrorEraRequest ' + h);
                assert.strictEqual(h && cEra, false, 'mirror and chain eras must not overlap');
                seen.push(h);
            }
            if (c.mirror < c.chain)
                assert.deepStrictEqual([...new Set(seen)].sort(), [false, true]);
            else
                assert.deepStrictEqual([...new Set(seen)], [false]);
        });
    }
});
