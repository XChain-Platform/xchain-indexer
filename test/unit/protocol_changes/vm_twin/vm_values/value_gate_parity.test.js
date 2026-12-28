'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ProtocolChanges = require('../../../../../src/protocol_changes.js');

const VM_ROOT = process.env.XCHAIN_VM_DIR || path.resolve(__dirname, '../../../../../../xchain-vm');
const ownKey = require(path.join(VM_ROOT, 'src/index/height_gates/gateway_own_key.js'));
const requestBytes = require(path.join(VM_ROOT, 'src/index/height_gates/attest_request_bytes.js'));

function assertParity(name, map, predicate, mainnetConstant, testnetConstant) {
    const row = ProtocolChanges.get('protocol_changes.changes.' + name);
    const expected = (value) => value === null ? ProtocolChanges.UNARMED : value;
    assert.strictEqual(row.mainnet_time, expected(map.mainnet));
    assert.strictEqual(row.testnet_time, expected(map.testnet));
    assert.strictEqual(row.regtest_time, expected(map.regtest));
    assert.strictEqual(ProtocolChanges[mainnetConstant], expected(map.mainnet));
    assert.strictEqual(ProtocolChanges[testnetConstant], expected(map.testnet));
    assert.strictEqual(predicate('regtest', 0), true);
    for (const network of ['mainnet', 'testnet']) {
        assert.strictEqual(predicate(network, map[network] - 1), false, network + ' below');
        assert.strictEqual(predicate(network, map[network]), true, network + ' at');
    }
    assert.strictEqual(predicate('unknown', 0), false);
}

describe('VM value gate parity @regression @tier1', function () {
    it('mirrors gateway own-key activation on every network', function () {
        assertParity(
            'GATEWAY_OWN_KEY', ownKey.GATEWAY_OWN_KEY_ACTIVATION,
            ownKey.isGatewayOwnKeyActive,
            'GATEWAY_OWN_KEY_MAINNET_TIME', 'GATEWAY_OWN_KEY_TESTNET_TIME');
    });

    it('mirrors attestation request-byte activation on every network', function () {
        assertParity(
            'ATTEST_REQUEST_BYTES', requestBytes.ATTEST_REQUEST_BYTES_ACTIVATION,
            requestBytes.isAttestRequestBytesActive,
            'ATTEST_REQUEST_BYTES_MAINNET_TIME', 'ATTEST_REQUEST_BYTES_TESTNET_TIME');
        const hostPaths = [
            'src/actions/execute/run_vm.js',
            'src/actions/execute/controller_guard.js',
            'src/actions/deploy/constructor_run.js',
        ];
        for (const relative of hostPaths) {
            const source = fs.readFileSync(path.resolve(__dirname, '../../../../../', relative), 'utf8');
            assert.match(source, /providerRequestBytes:\s*(?:this|deploy)\.providerRequestByteLimits/,
                relative + ' must pass the registry byte limits to the VM');
        }
    });
});
