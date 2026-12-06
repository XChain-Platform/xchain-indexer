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

const KEY = 'dispenser_canonical_wire_activation.DISPENSER_CANONICAL_WIRE_ACTIVATION';

describe('dispenser canonical wire gate row @regression @tier1', function () {
    it('starts on mainnet and regtest and carries per-chain testnet heights', function () {
        assert.deepStrictEqual(ProtocolChanges.get(KEY), {
            mainnet: 0,
            'BTC:testnet': 165450,
            'LTC:testnet': 5155700,
            'DOGE:testnet': 68153400,
            testnet: ProtocolChanges.UNARMED,
            regtest: 0,
        });
        assert.strictEqual(ProtocolChanges.activeAt(KEY, 'mainnet', 'BTC', 1, null), true);
        assert.strictEqual(ProtocolChanges.activeAt(KEY, 'testnet', 'BTC', 1, null), false);
        assert.strictEqual(ProtocolChanges.activeAt(KEY, 'testnet', 'BTC', 165450, null), true);
        assert.strictEqual(ProtocolChanges.activeAt(KEY, 'regtest', 'BTC', 0, null), true);
    });
});
