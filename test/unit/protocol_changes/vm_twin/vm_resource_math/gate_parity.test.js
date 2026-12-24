/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 ********************************************************************/
'use strict';

const assert = require('assert');
const path = require('path');
const ProtocolChanges = require('../../../../../src/protocol_changes.js');

const VM_ROOT = process.env.XCHAIN_VM_DIR || path.resolve(__dirname, '../../../../../../xchain-vm');
const math = require(path.join(VM_ROOT, 'src/index/height_gates/math_exact_arith.js'));

const HEIGHTS = {
    'BTC:mainnet': 982200, 'LTC:mainnet': 3238700, 'DOGE:mainnet': 6519700,
    'BTC:testnet': 168720, 'LTC:testnet': 5175540, 'DOGE:testnet': 68215100,
};

function check(rowName, map, predicate) {
    const row = ProtocolChanges.get(rowName);
    assert.deepStrictEqual({ ...row }, HEIGHTS);
    assert.deepStrictEqual({ ...map }, HEIGHTS);
    for (const [key, height] of Object.entries(HEIGHTS)) {
        const [coin, network] = key.split(':');
        assert.strictEqual(predicate(network, coin, height - 1), false, key + ' below');
        assert.strictEqual(predicate(network, coin, height), true, key + ' at');
    }
    assert.strictEqual(predicate('regtest', 'BTC', 0), true);
    assert.strictEqual(predicate('unknown', 'BTC', 0), false);
}

describe('VM exact-math gate parity', function () {
    it('mirrors the armed per-coin map on both sides of every height', function () {
        check('vm_math_exact_arith_activation.VM_MATH_EXACT_ARITH_ACTIVATION',
            math.MATH_EXACT_ARITH_ACTIVATION, math.isMathExactArithActive);
    });
});
