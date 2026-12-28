// @ts-nocheck
//
// Copyright (c) 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const XChainVM = require('xchain-vm');
const registry = require('../../../../src/consensus/gate_registry.js');
const { UNARMED } = require('../../../../src/protocol_changes/shared_rows.js');
const { vmFailureStatus } = require('../../../../src/utility/general.js');

const KEY = 'vm_allocation_meter_activation.VM_ALLOCATION_METER_ACTIVATION';
const GAS_SCHEDULE = { VM_BASE: 100, VM_STATE_READ: 100, VM_STATE_WRITE: 1000, VM_STATE_DELETE: 500, VM_ORACLE_READ: 100, VM_CROSSCHAIN_READ: 300,
    VM_ATTEST_REQUEST: 1000, VM_XCALL_REQUEST: 1000, VM_XCALL_CALLBACK: 20000, VM_EMISSION: 500, VM_COMPUTATION: 1, VM_GUARD_GAS_CEILING: 200000 };
// About 28 MiB of objects kept for under 700,000 gas.
const HEAVY = 'module.exports=function(){function C(z){if(z===true){' +
    Array.from({ length: 250 }, (_, i) => 'this.p' + i + '=1').join(';') + '}}' +
    'globalThis.first=new C(true);var of=Array.of,a=globalThis.keep=[];for(var i=0;i<33;i++)a.push(' +
    Array(400).fill('of.call(C)').join(',') + ');return a.length};';
// A write through super is outside the meter's closed syntax table.
const REFUSED = 'module.exports=function(){var o={m(){super.x=1;return 1}};return o.m()};';
const REFUSAL = 'unsupported syntax under the allocation meter';

describe('protocol changes VM allocation meter and native depth rows', function () {
    it('name the same heights, since the VM arms the two together', function () {
        assert.deepStrictEqual(registry.get('vm_native_depth_activation.VM_NATIVE_DEPTH_ACTIVATION'), registry.get(KEY));
    });

    it('have the metered size limit row beside them, armed with them and no later', function () {
        const size = registry.get('metered_size_limit_heights.METERED_SIZE_LIMIT_ACTIVATION'), meter = registry.get(KEY);
        for (const chain of ['BTC', 'LTC', 'DOGE'].flatMap((coin) => [coin + ':mainnet', coin + ':testnet']).concat('regtest')) {
            const [a, b] = [size[chain], meter[chain]];
            if (a === UNARMED || b === UNARMED) assert.strictEqual(a, b, chain); else assert.ok(a <= b, chain);
        }
    });
});

describe('protocol changes VM allocation-meter twin', function () {
    it('mirrors every VM slot and is boundary-exact on public networks', function () {
        const row = registry.get(KEY);
        assert.strictEqual(registry.registry.unitOf(KEY), 'height');
        for (const coin of ['BTC', 'LTC', 'DOGE']) {
            for (const network of ['mainnet', 'testnet']) {
                const key = coin + ':' + network;
                const vmValue = XChainVM.ALLOCATION_METER_ACTIVATION[key];
                assert.strictEqual(row[key], vmValue === null ? UNARMED : vmValue, key);
                assert.strictEqual(registry.activeAt(KEY, network, coin, vmValue - 1, null), false, key);
                assert.strictEqual(registry.activeAt(KEY, network, coin, vmValue, null), true, key);
            }
            assert.strictEqual(registry.activeAt(KEY, 'regtest', coin, 0, null), true, coin);
        }
    });

    it('refuses syntax outside the meter table at deploy only when the flag is exactly true', function () {
        const vm = new XChainVM({ gasSchedule: GAS_SCHEDULE, gasCeiling: 1000000 });
        assert.deepStrictEqual(vm.validateSyntax(REFUSED, { enforceAllocationSyntax: true }), { valid: false, error: REFUSAL });
        assert.strictEqual(vm.validateSyntax(REFUSED, { enforceAllocationSyntax: false }).valid, true);
        assert.strictEqual(vm.validateSyntax(REFUSED, {}).valid, true);
    });

    it('ends stored code outside the table as a failed run with a fixed charge only where armed', async function () {
        this.timeout(60000);
        const vm = new XChainVM({ gasSchedule: GAS_SCHEDULE, gasCeiling: 1000000,
            limits: { maxCpuTimeMs: 30000, maxMemory: 8, maxEmissions: 50, maxStateKeys: 10000, maxStateValueSize: 65536 } });
        const run = (network) => vm.execute({ code: REFUSED, state: {}, method: 'default', params: [], caller: 'addr', network,
            contractAddress: 'C:BTC:1', contractIndex: 1, blockContext: { height: 0, timestamp: 1900000000, hash: 'syntax' } });
        vm.beginBlock();
        try {
            const first = await run('regtest');
            const second = await run('regtest');
            assert.strictEqual(first.success, false);
            assert.strictEqual(first.error, 'error: banned syntax: ' + REFUSAL);
            assert.strictEqual(vmFailureStatus(first.error), 'failed');
            assert.ok(first.gasUsed > 0, 'the refusal is charged');
            assert.strictEqual(second.gasUsed, first.gasUsed, 'the charge is fixed');
            const live = await run('mainnet');
            assert.strictEqual(live.success, true, live.error);
        } finally { vm.endBlock(); await vm.shutdown(); }
    });

    it('runs past the configured memory limit only where the meter is armed', async function () {
        this.timeout(60000);
        const source = fs.readFileSync(path.join(__dirname, '../../../../src/actions/index.js'), 'utf8');
        const maxMemory = Number(/maxMemory:\s+(\d+),/.exec(source)[1]);
        assert.strictEqual(maxMemory, 8);
        const vm = new XChainVM({ execution: 'subprocess', gasSchedule: GAS_SCHEDULE, gasCeiling: 1000000,
            limits: { maxCpuTimeMs: 30000, maxMemory, maxEmissions: 50, maxStateKeys: 10000, maxStateValueSize: 65536 } });
        const run = (network) => vm.execute({ code: HEAVY, state: {}, method: 'default', params: [], caller: 'addr', network,
            contractAddress: 'C:BTC:1', contractIndex: 1, blockContext: { height: 0, timestamp: 1900000000, hash: 'heap' } });
        vm.beginBlock();
        try {
            const armed = await run('regtest');
            assert.strictEqual(armed.success, true, armed.error);
            const live = await run('mainnet');
            assert.match(String(live.error), /^out_of_(memory|resource)/);
        } finally { vm.endBlock(); await vm.shutdown(); }
    });
});
