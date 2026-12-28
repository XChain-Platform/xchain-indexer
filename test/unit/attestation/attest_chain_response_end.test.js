// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// The end of the Bitcoin-answer era. A request is judged the Bitcoin way only when
// start <= its BTC block < end, the mirror barrier is off only between its retirement
// height and that end, and a hub and an indexer give the same answer for every case.
// On mainnet neither row is armed, so no mainnet request is ever judged the Bitcoin way.

'use strict';

const assert = require('assert');
const path = require('path');

const response = require('../../../src/actions/attest/response.js');
const barrier = require('../../../src/hub/hub_db_sync/barriers/attest.js');
const gateRegistry = require('../../../src/consensus/gate_registry');
const { gateHeightMap, classifyGateMoves } = require('../../../src/consensus/retroactive/gate_heights.js');
const { siblingCheckout, skipOrFail } = require('../../helpers/sibling_checkout.js');

const HUB_ROOT = process.env.XCHAIN_HUB_DIR
    || path.resolve(__dirname, '../../../../xchain-hub');

const START_KEY = 'attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_ACTIVATION';
const END_KEY = 'attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_END';
const MIRROR_KEY = 'attest_response_mirror_activation.ATTEST_RESPONSE_MIRROR_ACTIVATION';
const END = 169121;
const MAINNET_BLOCKS = [981500, 982271, 982272, 1100000];

// [network, request block, judged the Bitcoin way]
const CASES = [
    ['testnet', 166299, false],
    ['testnet', 166300, true],
    ['testnet', 169120, true],
    ['testnet', 169121, false],
    ['testnet', 400000, false],
    ['mainnet', 0, false],
    ['mainnet', 166300, false],
    ['mainnet', 169121, false],
    ['mainnet', 981500, false],
    ['mainnet', 982271, false],
    ['mainnet', 982272, false],
    ['mainnet', 1100000, false],
    ['regtest', 0, true],
    ['regtest', 169121, true],
    ['regtest', 400000, true],
];

// [network, block, barrier off]
const BARRIER_CASES = [
    ['testnet', 166299, false],
    ['testnet', 166300, false],
    ['testnet', 166399, false],
    ['testnet', 166400, true],
    ['testnet', 169120, true],
    ['testnet', 169121, false],
    ['testnet', 400000, false],
    ['mainnet', 981500, false],
    ['mainnet', 982271, false],
    ['mainnet', 982272, false],
    ['mainnet', 982300, false],
    ['mainnet', 1100000, false],
    ['regtest', 99, false],
    ['regtest', 100, true],
    ['regtest', 400000, true],
];

function handler(network, coin = 'BTC') {
    return { config: { NETWORK: network, COIN: coin }, chainEra: response.chainEra };
}

function chainVerdict(network, block, coin) {
    return response.chainEra.call(handler(network, coin), { block_index: block });
}

function mirrorVerdict(network, block) {
    return response.isMirrorEraRequest.call(handler(network), { block_index: block });
}

function mirrorArmedAt(network, block) {
    return gateRegistry.activeAt(MIRROR_KEY, network, null, block, null);
}

// A sync whose watermark has reached nothing, so only a switched-off barrier is satisfied.
function barrierOff(network, block) {
    const sync = {
        enabled: true,
        network,
        admissionActiveAt: () => false,
        attestResponseWatermarkGraceS: 0,
        attestTableWatermark: () => 0,
    };
    return barrier.attestResponseSyncSatisfied.call(sync, 1700000000, block);
}

describe('ATTEST Bitcoin-answer era end @regression @tier1', function () {

    it('judges a request the Bitcoin way only from the start to below the end', function () {
        for (const [network, block, chain] of CASES) {
            assert.strictEqual(chainVerdict(network, block), chain, network + ' ' + block);
        }
    });

    it('puts every request that is not judged the Bitcoin way on the mirror once the mirror is armed', function () {
        for (const [network, block, chain] of CASES) {
            assert.strictEqual(mirrorVerdict(network, block), mirrorArmedAt(network, block) && !chain,
                network + ' ' + block);
        }
        assert.strictEqual(mirrorVerdict('testnet', END), true);
        assert.strictEqual(mirrorVerdict('testnet', 400000), true);
    });

    it('leaves both the start and the end unarmed on mainnet', function () {
        for (const key of [START_KEY, END_KEY]) {
            const row = gateRegistry.get(key);
            assert.strictEqual(row.mainnet, gateRegistry.UNARMED, key + ' mainnet');
            assert.strictEqual(row['BTC:mainnet'], gateRegistry.UNARMED, key + ' BTC:mainnet');
        }
        for (const block of MAINNET_BLOCKS) {
            assert.strictEqual(chainVerdict('mainnet', block), false, String(block));
        }
        assert.strictEqual(gateRegistry.get(END_KEY)['BTC:testnet'], END);
    });

    it('leaves LTC, DOGE and regtest without an end height', function () {
        const end = gateRegistry.get(END_KEY);
        for (const coin of ['LTC', 'DOGE']) {
            assert.strictEqual(gateHeightMap(gateRegistry, 'testnet', coin)[END_KEY], gateRegistry.UNARMED, coin);
            assert.ok(Number.isFinite(gateHeightMap(gateRegistry, 'testnet', coin)[START_KEY]), coin);
            assert.strictEqual(chainVerdict('testnet', END - 1, coin), false, coin);
        }
        assert.strictEqual(end.regtest, gateRegistry.UNARMED);
        assert.strictEqual(gateHeightMap(gateRegistry, 'testnet', 'BTC')[END_KEY], END);
    });

    it('switches the response barrier off only between its retirement height and the end', function () {
        for (const [network, block, off] of BARRIER_CASES) {
            assert.strictEqual(barrierOff(network, block), off, network + ' ' + block);
        }
    });

    it('waits on the mirror again from the end block', async function () {
        const sync = Object.assign({ network: 'testnet', enabled: true, streamWatermark: 7,
            _attestResponseWaiters: [], admissionActiveAt: () => false, attestResponseWatermarkGraceS: 0,
            tableWatermark: () => 0 }, barrier);
        assert.strictEqual(await sync.waitForAttestationResponseSync(1700000000, 5, END - 1), 7);
        await assert.rejects(sync.waitForAttestationResponseSync(1700000000, 5, END),
            /attestation response mirror barrier timed out/);
    });

    it('is accepted by the boot guard while the BTC testnet tip is below the end', function () {
        const current = gateHeightMap(gateRegistry, 'testnet', 'BTC');
        assert.strictEqual(current[END_KEY], END);
        const recorded = Object.assign({}, current);
        delete recorded[END_KEY];

        const early = classifyGateMoves({ recorded, current, tip: 168218, blockTimes: [] });
        assert.deepStrictEqual(early.refused, []);
        assert.deepStrictEqual(early.movable, []);
        assert.strictEqual(early.target, null);

        const late = classifyGateMoves({ recorded, current, tip: END, blockTimes: [] });
        assert.deepStrictEqual(late.refused.map((move) => move.key), [END_KEY]);
        assert.strictEqual(late.target, END);
    });

    it('gets the same verdict from a hub for every case', function () {
        const hubEra = path.join(HUB_ROOT, 'src/attestation/response_mirror_era.js');
        const verdict = siblingCheckout(__dirname, hubEra);
        if (!verdict.usable) return skipOrFail(this, verdict);
        const hub = require(hubEra);
        for (const [network, block, chain] of CASES) {
            assert.strictEqual(hub.isChainEraRequest(network, block), chain, 'hub ' + network + ' ' + block);
            assert.strictEqual(hub.isChainEraRequest(network, block), chainVerdict(network, block));
            assert.strictEqual(hub.isMirrorEraRequest(network, block), mirrorVerdict(network, block),
                'mirror ' + network + ' ' + block);
        }
        assert.strictEqual(hub.isChainEraRequest('testnet', END), false);
    });
});
