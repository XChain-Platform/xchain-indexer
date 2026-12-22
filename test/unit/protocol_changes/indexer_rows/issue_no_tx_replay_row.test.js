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

const KEY = 'issue_no_tx_replay_activation.ISSUE_NO_TX_REPLAY_ACTIVATION';
const COINS = ['BTC', 'LTC', 'DOGE'];

function active(network, coin, height){
    return ProtocolChanges.registry.activeAt(KEY, network, coin, height, null);
}

describe('ISSUE no-transaction replay row', function () {
    it('is active on regtest from genesis', function () {
        assert.strictEqual(ProtocolChanges.registry.unitOf(KEY), 'height');
        for(const coin of COINS.concat([null]))
            assert.strictEqual(active('regtest', coin, 0), true, String(coin));
    });

    it('leaves every public-network key unarmed', function () {
        const table = ProtocolChanges.get(KEY);
        for(const network of ['mainnet', 'testnet']){
            assert.strictEqual(table[network], UNARMED, network);
            for(const coin of COINS){
                assert.strictEqual(table[coin + ':' + network], UNARMED, coin + ' ' + network);
                assert.strictEqual(active(network, coin, UNARMED - 1), false, coin + ' ' + network);
            }
        }
    });

    it('moves no public-network gate when an indexer upgrades', function () {
        for(const network of ['mainnet', 'testnet']){
            for(const coin of COINS){
                const current = gateHeightMap(ProtocolChanges, network, coin);
                const recorded = { ...current };
                delete recorded[KEY];
                const moves = classifyGateMoves({ recorded, current, tip: 100000000, blockTimes: [] });
                assert.deepStrictEqual(moves.refused.map((move) => move.key), [], network + ' ' + coin);
            }
        }
    });
});
