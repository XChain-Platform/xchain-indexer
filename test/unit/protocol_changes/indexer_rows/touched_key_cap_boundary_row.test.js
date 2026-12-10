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

const assert = require('assert');
const ProtocolChanges = require('../../../../src/protocol_changes.js');
const { UNARMED } = require('../../../../src/protocol_changes/core.js');
const { gateHeightMap, classifyGateMoves } = require('../../../../src/consensus/retroactive/gate_heights.js');

const KEY = 'touched_key_cap_activation.TOUCHED_KEY_CAP_ACTIVATION';
const LIMIT = 'touched_key_cap_activation.MAX_TOUCHED_KEYS_PER_TX';
// The reader passes the indexer's own coin and block index, so each chain arms at its own height.
const MAINNET = { BTC: 981500, LTC: 3235500, DOGE: 6512500 };
const TESTNET = { BTC: 166300, LTC: 5162100, DOGE: 68166900 };
// Tips read for the 1.0.2 cut; every boundary sits above them.
const TIPS = {
    mainnet: { BTC: 979251, LTC: 3225900, DOGE: 6488366 },
    testnet: { BTC: 165652, LTC: 5128123, DOGE: 68151784 },
};

function active(network, coin, height){
    return ProtocolChanges.registry.activeAt(KEY, network, coin, height, null);
}

describe('1.0.2 touched-key cap row @regression @tier1', function () {
    it('caps a fan-out transaction at one thousand touched keys', function () {
        assert.strictEqual(ProtocolChanges.get(LIMIT), 1000);
        assert.strictEqual(ProtocolChanges.registry.unitOf(LIMIT), 'constant');
    });

    for(const [network, heights] of Object.entries({ mainnet: MAINNET, testnet: TESTNET })){
        for(const coin of Object.keys(heights)){
            it('holds the cap off below the ' + coin + ' ' + network + ' boundary and on at it', function () {
                assert.strictEqual(active(network, coin, 0), false);
                assert.strictEqual(active(network, coin, heights[coin] - 1), false);
                assert.strictEqual(active(network, coin, heights[coin]), true);
            });
        }
    }

    it('records a future boundary on every mainnet and testnet indexer, so an upgrade moves no gate', function () {
        for(const [network, heights] of Object.entries({ mainnet: MAINNET, testnet: TESTNET })){
            for(const coin of Object.keys(heights)){
                const current = gateHeightMap(ProtocolChanges, network, coin);
                assert.strictEqual(current[KEY], heights[coin], network + ' ' + coin);
                const recorded = { ...current };
                delete recorded[KEY];
                const moves = classifyGateMoves({ recorded, current, tip: TIPS[network][coin], blockTimes: [] });
                assert.deepStrictEqual(moves.refused.map(move => move.key), [], network + ' ' + coin);
            }
        }
    });

    it('leaves bare testnet unarmed and regtest active from genesis', function () {
        assert.strictEqual(ProtocolChanges.get(KEY).testnet, UNARMED);
        assert.strictEqual(active('testnet', null, 999999999), false);
        assert.strictEqual(active('regtest', 'BTC', 0), true);
    });
});
