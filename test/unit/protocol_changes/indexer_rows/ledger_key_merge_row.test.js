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
const { gateHeightMap, classifyGateMoves } = require('../../../../src/consensus/retroactive/gate_heights.js');

const KEY = 'ledger_key_merge_activation.LEDGER_KEY_MERGE_ACTIVATION';
const COINS = ['BTC', 'LTC', 'DOGE'];

function active(network, coin, height){
    return ProtocolChanges.registry.activeAt(KEY, network, coin, height, null);
}

describe('ledger key merge row', function () {
    it('is a height row active on regtest from genesis', function () {
        assert.strictEqual(ProtocolChanges.registry.unitOf(KEY), 'height');
        for(const coin of COINS.concat([null]))
            assert.strictEqual(active('regtest', coin, 0), true, String(coin));
    });

    it('pins every mainnet and testnet key to the release heights', function () {
        const table = ProtocolChanges.get(KEY);
        const expected = {
            mainnet: { BTC: 982272, LTC: 3238988, DOGE: 6520420 },
            testnet: { BTC: 169121, LTC: 5206175, DOGE: 68219171 },
        };
        for(const network of ['mainnet', 'testnet']){
            assert.strictEqual(table[network], ProtocolChanges.UNARMED, network);
            for(const coin of COINS){
                const height = expected[network][coin];
                assert.strictEqual(table[coin + ':' + network], height, coin + ' ' + network);
                assert.strictEqual(active(network, coin, height - 1), false, coin + ' ' + network);
                assert.strictEqual(active(network, coin, height), true, coin + ' ' + network);
            }
        }
    });

    it('records no retroactive move below each scheduled public boundary', function () {
        for(const network of ['mainnet', 'testnet']){
            for(const coin of COINS){
                const current = gateHeightMap(ProtocolChanges, network, coin);
                const recorded = { ...current };
                delete recorded[KEY];
                const moves = classifyGateMoves({ recorded, current, tip: current[KEY] - 1, blockTimes: [] });
                assert.deepStrictEqual(moves.refused.map((move) => move.key), [], network + ' ' + coin);
            }
        }
    });
});
