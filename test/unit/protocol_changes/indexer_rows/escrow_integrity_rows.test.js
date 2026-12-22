// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const ProtocolChanges = require('../../../../src/protocol_changes.js');

const KEYS = [
    'ownership_escrow_holder_activation.OWNERSHIP_ESCROW_HOLDER_ACTIVATION',
    'order_complete_residual_refund_activation.ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION',
    'bridge_escrow_release_scope_activation.BRIDGE_ESCROW_RELEASE_SCOPE_ACTIVATION',
];

describe('escrow integrity activation rows @regression @tier1', function () {
    for(const key of KEYS){
        it(key + ' stays unarmed on public networks and starts at regtest genesis', function () {
            for(const network of ['mainnet', 'testnet']){
                for(const coin of ['BTC', 'LTC', 'DOGE'])
                    assert.strictEqual(ProtocolChanges.activeAt(key, network, coin,
                        ProtocolChanges.UNARMED - 1, null), false);
            }
            assert.strictEqual(ProtocolChanges.activeAt(key, 'regtest', 'BTC', -1, null), false);
            assert.strictEqual(ProtocolChanges.activeAt(key, 'regtest', 'BTC', 0, null), true);
        });
    }
});
