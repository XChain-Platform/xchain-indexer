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

const KEY = 'same_token_offer_refusal_activation.SAME_TOKEN_OFFER_REFUSAL_ACTIVATION';

describe('same-token offer refusal gate row @regression @tier1', function () {
    it('uses the registry mainnet value, retains the testnet fallback, and starts at regtest genesis', function () {
        const row = ProtocolChanges.get(KEY);
        assert.deepStrictEqual(row, {
            mainnet: row.mainnet,
            testnet: ProtocolChanges.UNARMED,
            regtest: 0,
            'BTC:testnet': 158557,
            'LTC:testnet': 4949697,
            'DOGE:testnet': 68035864,
        });
        assert.strictEqual(ProtocolChanges.registry.activeAt(KEY, 'mainnet', 'BTC', 9999999998, null),
            9999999998 >= row.mainnet);
        assert.strictEqual(ProtocolChanges.registry.activeAt(KEY, 'testnet', 'BTC', 158556, null), false);
        assert.strictEqual(ProtocolChanges.registry.activeAt(KEY, 'testnet', 'BTC', 158557, null), true);
        assert.strictEqual(ProtocolChanges.registry.activeAt(KEY, 'regtest', 'BTC', 0, null), true);
    });
});
