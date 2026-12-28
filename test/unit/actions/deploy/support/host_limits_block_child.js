/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 **********************************************************************
 * Standalone script: run blocks of contracts on a node under the limits selected by the
 * caller, and print the results plus worker CPU measurements as JSON.
 ********************************************************************/

'use strict';

function installCpuProbe() {
    const starts = new Map();
    const send = process.send;
    if (!send) return;
    process.prependListener('message', (message) => {
        if (message && message.type === 'execute') starts.set(message.id, process.cpuUsage());
    });
    process.send = function (message, ...args) {
        if (message && message.type === 'result' && starts.has(message.id)) {
            const elapsed = process.cpuUsage(starts.get(message.id));
            starts.delete(message.id);
            if (message.result && message.result.__hostLimitsCpuMicros === undefined)
                message.result.__hostLimitsCpuMicros = elapsed.user + elapsed.system;
        }
        return send.call(this, message, ...args);
    };
}

if (process.env.XCHAIN_HOST_CPU_PROBE === '1' && require.main !== module) {
    installCpuProbe();
} else {
const path = require('path');
const { contract, runBlock, vmRoot, createNode } = require('./block_run.js');

const ONE = contract('return 1;');
// Spends its whole gas, which takes the engine a good part of a second.
const BUSY = contract('var m = new Set(); for (var i = 0; i < 250; i++) m.add(i); for (;;) m.forEach(isNaN);');
const BLOCK = [
    { action: 'DEPLOY', code: ONE },
    { action: 'EXECUTE', code: ONE },
    { action: 'EXECUTE', code: BUSY },
    { action: 'EXECUTE', code: ONE },
];
const helper = (name) => require.resolve(path.join(
    process.env.XCHAIN_VM_SOURCE_DIR || vmRoot(), 'test', 'helpers', 'deep_stack', name));

async function timedBusy(vm) {
    const execute = vm.execute;
    let cpuMicros;
    vm.execute = async function (...args) {
        const result = await execute.apply(this, args);
        cpuMicros = result.__hostLimitsCpuMicros;
        return result;
    };
    try {
        const block = await runBlock(vm, [BLOCK[2]]);
        return { cpuMs: cpuMicros / 1000, block };
    } finally {
        vm.execute = execute;
    }
}

async function margin() {
    const vm = createNode();
    try {
        const usual = await runBlock(vm, BLOCK);
        const samples = [];
        for (let i = 0; i < 4; i++) samples.push(await timedBusy(vm));
        const hostFaultWallMs = require(path.join(vmRoot(), 'src', 'consensus-wall-clock.js')).HOST_FAULT_WALL_MS;
        const { RELEASE_CONTRACT_GAS: releaseGasCeiling } =
            require('../../../../../src/actions/execute/native_metered_gas.js');
        return { usual, samples, hostFaultWallMs, releaseGasCeiling };
    } finally {
        await vm.shutdown();
    }
}

async function freeBlockWithBusyCpu() {
    const vm = createNode();
    try {
        const usual = await runBlock(vm, BLOCK);
        return { usual, busyCpuMs: (await timedBusy(vm)).cpuMs };
    } finally {
        await vm.shutdown();
    }
}

async function safety() {
    const { usual, busyCpuMs } = await freeBlockWithBusyCpu();
    const shortWallMs = 20;
    const priorNodeOptions = process.env.NODE_OPTIONS;
    process.env.XVM_TEST_WALL_MS = String(shortWallMs);
    process.env.NODE_OPTIONS = (priorNodeOptions || '') + ' --require=' + helper('short_wall_clock.js');
    const shortVm = createNode();
    let halted;
    try {
        halted = await runBlock(shortVm, BLOCK);
    } finally {
        await shortVm.shutdown();
        delete process.env.XVM_TEST_WALL_MS;
        if (priorNodeOptions === undefined) delete process.env.NODE_OPTIONS;
        else process.env.NODE_OPTIONS = priorNodeOptions;
    }
    const retryVm = createNode();
    try {
        return { usual, busyCpuMs, shortWallMs, halted, retried: await runBlock(retryVm, BLOCK) };
    } finally {
        await retryVm.shutdown();
    }
}

async function main(mode) {
    process.env.XCHAIN_HOST_CPU_PROBE = '1';
    process.env.NODE_OPTIONS = (process.env.NODE_OPTIONS || '') + ' --require=' + __filename;
    if (mode === 'margin') process.stdout.write('@@' + JSON.stringify(await margin()) + '\n');
    else if (mode === 'safety') process.stdout.write('@@' + JSON.stringify(await safety()) + '\n');
    else {
        const vm = createNode(), tries = [];
        try {
            for (let i = 0; i < (mode === 'twice' ? 2 : 1); i++) tries.push(await runBlock(vm, BLOCK));
            process.stdout.write('@@' + JSON.stringify(tries) + '\n');
        } finally {
            await vm.shutdown();
        }
    }
    process.exit(0);
}

main(process.argv[2]);
}
