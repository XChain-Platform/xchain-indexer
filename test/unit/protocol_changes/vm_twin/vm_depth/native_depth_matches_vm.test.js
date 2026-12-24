// @ts-nocheck
//
// Copyright (c) 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const XChainVM = require('xchain-vm');
const registry = require('../../../../../src/consensus/gate_registry.js');
const { UNARMED } = require('../../../../../src/protocol_changes/shared_rows.js');
const { vmFailureStatus } = require('../../../../../src/utility/general.js');

const KEY = 'vm_native_depth_activation.VM_NATIVE_DEPTH_ACTIVATION';
const GAS_SCHEDULE = { VM_BASE: 100, VM_STATE_READ: 100, VM_STATE_WRITE: 1000, VM_STATE_DELETE: 500, VM_ORACLE_READ: 100, VM_CROSSCHAIN_READ: 300,
    VM_ATTEST_REQUEST: 1000, VM_XCALL_REQUEST: 1000, VM_XCALL_CALLBACK: 20000, VM_EMISSION: 500, VM_COMPUTATION: 1, VM_GUARD_GAS_CEILING: 200000 };
// The depth guard would read this character reader if the harness did not keep its own.
const REPLACED_READER = 'module.exports=function(){String.prototype.charCodeAt=function(){return 65};' +
    'JSON.parse("[".repeat(300)+"]".repeat(300),function(k,v){return v});return "ok"};';
const FAULT = 'out_of_stack: maximum call depth exceeded';

describe('protocol changes VM native-depth twin', function () {
    it('mirrors every VM slot and is boundary-exact on public networks', function () {
        const row = registry.get(KEY);
        assert.strictEqual(registry.registry.unitOf(KEY), 'height');
        for (const coin of ['BTC', 'LTC', 'DOGE']) {
            for (const network of ['mainnet', 'testnet']) {
                const key = coin + ':' + network;
                const vmValue = XChainVM.NATIVE_DEPTH_ACTIVATION[key];
                assert.strictEqual(row[key], vmValue === null ? UNARMED : vmValue, key);
                assert.strictEqual(registry.activeAt(KEY, network, coin, vmValue - 1, null), false, key);
                assert.strictEqual(registry.activeAt(KEY, network, coin, vmValue, null), true, key);
            }
            assert.strictEqual(registry.activeAt(KEY, 'regtest', coin, 0, null), true, coin);
            assert.strictEqual(XChainVM.isNativeDepthActive('regtest', coin, 0), true, coin);
        }
    });

    it('ends a deep parse behind a replaced character reader the same way only where armed', async function () {
        this.timeout(60000);
        const vm = new XChainVM({ gasSchedule: GAS_SCHEDULE, gasCeiling: 1000000,
            limits: { maxCpuTimeMs: 30000, maxMemory: 8, maxEmissions: 50, maxStateKeys: 10000, maxStateValueSize: 65536 } });
        const run = (network) => vm.execute({ code: REPLACED_READER, state: {}, method: 'default', params: [], caller: 'addr', network,
            contractAddress: 'C:BTC:1', contractIndex: 1, blockContext: { height: 0, timestamp: 1900000000, hash: 'depth' } });
        vm.beginBlock();
        try {
            const armed = await run('regtest');
            assert.strictEqual(armed.success, false);
            assert.strictEqual(armed.error, FAULT);
            assert.strictEqual(armed.gasUsed, 1000000);
            assert.strictEqual(vmFailureStatus(armed.error), 'out_of_resource');
            const live = await run('mainnet');
            assert.strictEqual(live.success, true, live.error);
        } finally { vm.endBlock(); await vm.shutdown(); }
    });
});
