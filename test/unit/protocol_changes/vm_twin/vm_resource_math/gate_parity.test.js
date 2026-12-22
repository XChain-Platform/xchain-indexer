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

function check(rowName, map, predicate) {
    const row = ProtocolChanges.get(rowName);
    for (const key of Object.keys(map)) assert.strictEqual(row[key], map[key], key);
    assert.strictEqual(predicate('regtest', 'BTC', 0), true);
    assert.strictEqual(predicate('mainnet', 'BTC', Number.MAX_SAFE_INTEGER), false);
    assert.strictEqual(predicate('testnet', 'BTC', Number.MAX_SAFE_INTEGER), false);
    assert.strictEqual(predicate('unknown', 'BTC', 0), false);
}

describe('VM exact-math gate parity', function () {
    it('mirrors the unarmed per-coin map and regtest genesis resolution', function () {
        check('vm_math_exact_arith_activation.VM_MATH_EXACT_ARITH_ACTIVATION',
            math.MATH_EXACT_ARITH_ACTIVATION, math.isMathExactArithActive);
    });
});
