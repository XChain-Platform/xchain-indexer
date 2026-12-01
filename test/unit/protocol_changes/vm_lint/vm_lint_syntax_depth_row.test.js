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
const registry = require('../../../../src/consensus/gate_registry.js');

const KEY = 'vm_lint_syntax_depth_heights.VM_LINT_SYNTAX_DEPTH_ACTIVATION';
const UNARMED = 9999999999;

describe('protocol_changes VM lint syntax-depth row', function () {
    it('registers the per-chain height map with registry-defined mainnet and sized testnet activations', function () {
        assert.strictEqual(registry.registry.unitOf(KEY), 'height');
        const row = registry.get(KEY);
        assert.deepStrictEqual(row, {
            'BTC:mainnet': row['BTC:mainnet'],
            'LTC:mainnet': row['LTC:mainnet'],
            'DOGE:mainnet': row['DOGE:mainnet'],
            'BTC:testnet': 156908,
            'LTC:testnet': 4927400,
            'DOGE:testnet': 68005165,
            testnet: UNARMED,
            regtest: 0,
        });
    });

    it('is active on regtest, follows mainnet, and arms on testnet from its v0.24.0 height', function () {
        const TESTNET = { BTC: 156908, LTC: 4927400, DOGE: 68005165 };
        const row = registry.get(KEY);
        assert.strictEqual(registry.activeAt(KEY, 'regtest', 'BTC', 0, null), true);
        for (const coin of ['BTC', 'LTC', 'DOGE']) {
            assert.strictEqual(registry.activeAt(KEY, 'mainnet', coin, UNARMED - 1, null),
                UNARMED - 1 >= row[coin + ':mainnet'], coin + ':mainnet');
            assert.strictEqual(registry.activeAt(KEY, 'testnet', coin, TESTNET[coin] - 1, null), false, coin + ':testnet below');
            assert.strictEqual(registry.activeAt(KEY, 'testnet', coin, TESTNET[coin], null), true, coin + ':testnet at');
        }
    });
});
