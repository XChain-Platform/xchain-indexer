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

const KEYS = [
    'sweep_list_sleep_activation.SWEEP_LIST_SLEEP_ACTIVATION',
    'source_payout_list_policy_activation.SOURCE_PAYOUT_LIST_POLICY_ACTIVATION',
];
const COINS = ['BTC', 'LTC', 'DOGE'];

describe('token policy gap gate rows @regression @tier1', function () {
    for(const key of KEYS){
        it(key + ' is regtest-active and public-network unarmed', function () {
            const row = ProtocolChanges.get(key);
            assert.strictEqual(ProtocolChanges.registry.unitOf(key), 'height');
            assert.strictEqual(row.regtest, 0);
            assert.strictEqual(ProtocolChanges.registry.activeAt(key, 'regtest', 'BTC', 0, null), true);
            for(const network of ['mainnet', 'testnet']){
                assert.strictEqual(row[network], UNARMED);
                for(const coin of COINS){
                    assert.strictEqual(row[coin + ':' + network], UNARMED);
                    assert.strictEqual(ProtocolChanges.registry.activeAt(key, network, coin, UNARMED - 1, null), false);
                }
            }
        });
    }
});
