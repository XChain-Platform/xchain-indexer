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

const KEY = 'slash_oracle_admission_tail_activation.SLASH_ORACLE_ADMISSION_TAIL_ACTIVATION';

describe('SLASH oracle admission-tail gate row @regression @tier1', function () {
    it('is unarmed on public networks and active from regtest genesis', function () {
        assert.deepStrictEqual(ProtocolChanges.get(KEY), {
            mainnet: 0,
            'BTC:testnet': 165100,
            'LTC:testnet': 5127700,
            'DOGE:testnet': 68143300,
            testnet: 165100,
            regtest: 0,
        });
        assert.strictEqual(ProtocolChanges.registry.activeAt(KEY, 'mainnet', 'BTC', 0, null), true);
        assert.strictEqual(ProtocolChanges.registry.activeAt(KEY, 'testnet', 'BTC', 165099, null), false);
        assert.strictEqual(ProtocolChanges.registry.activeAt(KEY, 'testnet', 'BTC', 165100, null), true);
        assert.strictEqual(ProtocolChanges.registry.activeAt(KEY, 'testnet', 'LTC', 5127699, null), false);
        assert.strictEqual(ProtocolChanges.registry.activeAt(KEY, 'testnet', 'DOGE', 68143300, null), true);
        assert.strictEqual(ProtocolChanges.registry.activeAt(KEY, 'regtest', 'BTC', 0, null), true);
    });
});
