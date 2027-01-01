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
const { GATE: KEY } = require('../../../../src/consensus/xchain_fee_lane.js');

const COINS = ['BTC', 'LTC', 'DOGE'];
const PUBLIC = ['mainnet', 'testnet'];
const CAPS = ['execute_fee_cap_activation.EXECUTE_FEE_CAP_ACTIVATION', 'deploy_fee_cap_activation.DEPLOY_FEE_CAP_ACTIVATION'];

// The height a table gives one chain: its own key first, then the bare network.
function heightOf(key, coin, network){
    const table = ProtocolChanges.get(key);
    const own = table[coin + ':' + network];
    return own === undefined ? table[network] : own;
}

function active(network, coin, height){
    return ProtocolChanges.registry.activeAt(KEY, network, coin, height, null);
}

describe('all-chains XCHAIN fee row', function () {
    it('is a height row active on regtest from genesis', function () {
        assert.strictEqual(ProtocolChanges.registry.unitOf(KEY), 'height');
        for(const coin of COINS.concat([null]))
            assert.strictEqual(active('regtest', coin, 0), true, String(coin));
    });

    it('gives a chain added later the rule from its first block, without a line of its own', function () {
        for(const network of PUBLIC.concat(['regtest']))
            assert.strictEqual(active(network, 'NEWCOIN', 0), true, network);
    });

    it('names each public chain that already has blocks, and starts none of them at zero', function () {
        const table = ProtocolChanges.get(KEY);
        const named = PUBLIC.flatMap((network) => COINS.map((coin) => coin + ':' + network));
        assert.deepStrictEqual(Object.keys(table).sort(), PUBLIC.concat(['regtest'], named).sort());
        for(const network of PUBLIC){
            for(const coin of COINS){
                const height = table[coin + ':' + network];
                assert.ok(height > 0, coin + ' ' + network);
                assert.strictEqual(active(network, coin, height - 1), false, coin + ' ' + network);
                assert.strictEqual(active(network, coin, height), true, coin + ' ' + network);
            }
        }
    });

    // The fee caps bound what a metered run may charge a balance, so the lane never opens first.
    it('never starts on a public chain before the contract fee caps do', function () {
        for(const cap of CAPS)
            for(const network of PUBLIC)
                for(const coin of COINS)
                    assert.ok(heightOf(KEY, coin, network) >= heightOf(cap, coin, network), [cap, coin, network].join(' '));
    });

    it('records no retroactive move while the tip is below the start height', function () {
        for(const network of PUBLIC){
            for(const coin of COINS){
                const current = gateHeightMap(ProtocolChanges, network, coin);
                const recorded = { ...current };
                delete recorded[KEY];
                const moves = classifyGateMoves({ recorded, current, tip: current[KEY] - 1, blockTimes: [] });
                assert.deepStrictEqual(moves.refused.map((move) => move.key), [], network + ' ' + coin);
            }
        }
    });

    it('refuses an installation that comes after the start height', function () {
        const current = { ...gateHeightMap(ProtocolChanges, 'mainnet', 'DOGE'), [KEY]: 1000 };
        const recorded = { ...current };
        delete recorded[KEY];
        const moves = classifyGateMoves({ recorded, current, tip: 1000, blockTimes: [] });
        assert.deepStrictEqual(moves.refused.map((move) => move.key), [KEY]);
    });
});
