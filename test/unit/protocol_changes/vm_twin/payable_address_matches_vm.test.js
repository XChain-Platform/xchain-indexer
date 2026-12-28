// @ts-nocheck
//
// Copyright (c) 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const XChainVM = require('xchain-vm');
const registry = require('../../../../src/consensus/gate_registry.js');
const { UNARMED } = require('../../../../src/protocol_changes/shared_rows.js');

const KEY = 'vm_payable_address_heights.VM_PAYABLE_ADDRESS_ACTIVATION';

describe('protocol changes VM payable-address twin', function () {
    it('mirrors every VM slot and is boundary-exact on public networks', function () {
        const row = registry.get(KEY);
        assert.strictEqual(registry.registry.unitOf(KEY), 'height');
        for (const coin of ['BTC', 'LTC', 'DOGE']) {
            for (const network of ['mainnet', 'testnet']) {
                const key = coin + ':' + network;
                const vmValue = XChainVM.VM_PAYABLE_ADDRESS_ACTIVATION[key];
                assert.strictEqual(row[key], vmValue === null ? UNARMED : vmValue, key);
                assert.strictEqual(registry.activeAt(KEY, network, coin, vmValue - 1, null), false, key);
                assert.strictEqual(registry.activeAt(KEY, network, coin, vmValue, null), true, key);
            }
            assert.strictEqual(registry.activeAt(KEY, 'regtest', coin, 0, null), true, coin);
        }
    });
});
