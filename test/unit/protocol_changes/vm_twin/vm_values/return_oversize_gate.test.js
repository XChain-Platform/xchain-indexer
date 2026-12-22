'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md.

const assert = require('assert');
const path = require('path');
const ProtocolChanges = require('../../../../../src/protocol_changes.js');

const KEY = 'return_oversize_heights.RETURN_OVERSIZE_ACTIVATION';
const VM_ROOT = process.env.XCHAIN_VM_DIR || path.resolve(__dirname, '../../../../../../xchain-vm');
const vmGate = require(path.join(VM_ROOT, 'src/index/height_gates/return_oversize.js'));
const COIN_KEYS = [
    'BTC:mainnet', 'LTC:mainnet', 'DOGE:mainnet',
    'BTC:testnet', 'LTC:testnet', 'DOGE:testnet',
];

describe('return oversize VM gate parity @regression @tier1', function () {
    it('keeps every live-network slot unarmed on both sides', function () {
        const row = ProtocolChanges.get(KEY);
        for (const key of COIN_KEYS) {
            assert.strictEqual(vmGate.RETURN_OVERSIZE_ACTIVATION[key], null, key + ' VM');
            assert.strictEqual(row[key], ProtocolChanges.UNARMED, key + ' indexer');
            const [coin, network] = key.split(':');
            assert.strictEqual(vmGate.isReturnOversizeActive(network, coin, 1e9), false, key);
            assert.strictEqual(ProtocolChanges.activeAt(KEY, network, coin, 1e9, null), false, key);
        }
    });

    it('activates from regtest genesis on both sides', function () {
        assert.strictEqual(ProtocolChanges.get(KEY).regtest, 0);
        assert.strictEqual(vmGate.isReturnOversizeActive('regtest', 'BTC', 0), true);
        assert.strictEqual(ProtocolChanges.activeAt(KEY, 'regtest', 'BTC', 0, null), true);
    });
});
