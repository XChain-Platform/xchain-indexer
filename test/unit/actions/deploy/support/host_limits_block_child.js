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
 * Standalone script: run one block of contracts on a node under whatever limits the caller
 * set, and print each try as JSON. Its argument says how: once, twice, or slow, which runs
 * it at full speed, then with the worker slowed past a short wall clock, then freely again.
 ********************************************************************/

'use strict';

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
const helper = (name) => require.resolve(path.join(vmRoot(), 'test', 'helpers', 'deep_stack', name));

async function slow(vm) {
    process.env.XVM_TEST_WALL_MS = '5000';
    process.env.NODE_OPTIONS = (process.env.NODE_OPTIONS || '') + ' --require=' + helper('short_wall_clock.js');
    const usual = await runBlock(vm, BLOCK);
    const release = require(helper('slow_process.js')).slowProcess(vm._deep._child, 0.98);
    let slowed;
    try { slowed = await runBlock(vm, BLOCK); } finally { release(); }
    return [usual, slowed, await runBlock(vm, BLOCK)];
}

async function main(mode) {
    const vm = createNode(), tries = [];
    if (mode === 'slow') tries.push(...await slow(vm));
    else for (let i = 0; i < (mode === 'twice' ? 2 : 1); i++) tries.push(await runBlock(vm, BLOCK));
    process.stdout.write('@@' + JSON.stringify(tries) + '\n');
    await vm.shutdown();
    process.exit(0);
}

main(process.argv[2]);
