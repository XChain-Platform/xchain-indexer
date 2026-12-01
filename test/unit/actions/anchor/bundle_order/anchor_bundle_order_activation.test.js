// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

const assert = require('assert');
const gateRegistry = require('../../../../../src/consensus/gate_registry');

const BUNDLE_ORDER_KEY = 'anchor_bundle_order_activation.ANCHOR_BUNDLE_ORDER_ACTIVATION';
const ANCHOR_KEY = 'anchor_activation.ANCHOR_ACTIVATION';

describe('ANCHOR bundle order activation', function () {
    it('is active from genesis on regtest and fails closed for invalid heights', function () {
        assert.strictEqual(gateRegistry.activeAt(BUNDLE_ORDER_KEY, 'regtest', null, 70000000, null), true);
        assert.strictEqual(gateRegistry.activeAt(BUNDLE_ORDER_KEY, 'regtest', null, 0, null), true);
        assert.strictEqual(gateRegistry.activeAt(BUNDLE_ORDER_KEY, 'regtest', null, NaN, null), false);
        assert.strictEqual(gateRegistry.activeAt(BUNDLE_ORDER_KEY, 'regtest', null, null, null), false);
        assert.strictEqual(gateRegistry.activeAt(BUNDLE_ORDER_KEY, 'regtest', null, undefined, null), false);
    });

    it('reads the mainnet value, keeps the bare testnet entry inert, and rejects an unknown network', function () {
        const mainnet = gateRegistry.get(BUNDLE_ORDER_KEY).mainnet;
        assert.strictEqual(gateRegistry.activeAt(BUNDLE_ORDER_KEY, 'mainnet', null, 70000000, null),
            70000000 >= mainnet);
        assert.strictEqual(gateRegistry.activeAt(BUNDLE_ORDER_KEY, 'testnet', null, 70000000, null), false);
        assert.strictEqual(gateRegistry.activeAt(BUNDLE_ORDER_KEY, 'bogus', null, 70000000, null), false);
    });

    it('has the ANCHOR gate active on every network at the bundle test height', function () {
        assert.strictEqual(gateRegistry.activeAt(ANCHOR_KEY, 'mainnet', null, 70000000, null), true);
        assert.strictEqual(gateRegistry.activeAt(ANCHOR_KEY, 'testnet', null, 70000000, null), true);
        assert.strictEqual(gateRegistry.activeAt(ANCHOR_KEY, 'regtest', null, 70000000, null), true);
    });
});
