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
 * A node short of address space, or slowed until a contract reaches the wall clock, stops
 * at that contract and stores nothing for it. The same block on a node with room and time,
 * or on the slow one once it is fast again, stores the usual rows.
 *
 * The real sibling VM runs in child processes, which also take the limits.
 ********************************************************************/

'use strict';

const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { siblingCheckout, skipOrFail } = require('../../../helpers/sibling_checkout.js');

const CHILD = path.join(__dirname, 'support', 'host_limits_block_child.js');
const CPU_MARGIN = 200;

describe('a block on a host short of memory or time @regression @tier1', function () {
    this.timeout(240000);
    let vmRoot;

    before(function () {
        vmRoot = process.env.XCHAIN_VM_DIR || path.resolve(__dirname, '../../../../../xchain-vm');
        skipOrFail(this, siblingCheckout(__dirname, vmRoot), 'the host limits test');
    });

    // The blocks a node ran in this mode, in a process with kb of address space. A process that
    // died gives null, and must have died before it recorded any contract result.
    function blocks(mode, kb = 'unlimited') {
        const env = Object.assign({}, process.env, { XCHAIN_VM_DIR: vmRoot });
        const run = spawnSync('bash', ['-c', 'ulimit -c 0; ulimit -v ' + kb + '; exec "$0" "$1" ' + mode, process.execPath, CHILD],
            { env, encoding: 'utf8', timeout: 200000, maxBuffer: 1024 * 1024 });
        const line = (run.stdout || '').split('\n').find((l) => l.startsWith('@@'));
        assert.ok(line || kb !== 'unlimited', String(run.error || run.stderr).slice(-800));
        if (!line) assert.doesNotMatch(run.stdout, /(DEPLOY|EXECUTE) : /, 'a dead node had recorded a result');
        return line ? JSON.parse(line.slice(2)) : null;
    }

    function assertUsual(block) {
        assert.strictEqual(block.halted, null);
        assert.deepStrictEqual(block.stored.map((s) => s.status), ['valid', 'valid', 'out_of_resource', 'valid']);
    }

    // macOS does not enforce the limit.
    (process.platform === 'linux' ? it : it.skip)('stops and stores no row under 1.6 GB of address space', function () {
        const [usual] = blocks('once');
        assertUsual(usual);
        // At 1.6 GB an x86-64 node dies as it starts and an arm64 one still runs the block. The
        // limits around it reach the state between, where the node lives and its worker does not.
        const short = [2200000, 1600000, 1300000, 1100000].map((kb) => blocks('twice', kb)).flat().filter(Boolean);
        const halted = short.filter((block) => block.halted !== null);
        assert.ok(halted.length >= 2, 'no limit stopped the node on both tries: ' + JSON.stringify(short));
        for (const block of halted) {
            assert.match(String(block.halted), /^executor /);
            assert.deepStrictEqual(block.stored, usual.stored.slice(0, block.stored.length), 'only whole results may be stored');
        }
        for (const block of short) if (block.halted === null) assert.deepStrictEqual(block, usual);
    });

    it('keeps a 200x full-speed CPU margin below the live host-fault clock', function () {
        const proof = blocks('margin');
        assertUsual(proof.usual);
        for (const sample of proof.samples) {
            const busy = sample.block.stored[0];
            const row = busy.rows[0][0];
            assert.strictEqual(sample.block.halted, null);
            assert.strictEqual(busy.status, 'out_of_resource');
            assert.strictEqual(row.ERROR_MESSAGE, 'out_of_gas: used 250001 of 250000');
            assert.strictEqual(row.GAS_LIMIT, proof.releaseGasCeiling);
            assert.strictEqual(row.GAS_USED, proof.releaseGasCeiling);
            assert.ok(sample.cpuMs > 0, 'worker CPU accounting did not advance');
        }
        const bestCpuMs = Math.min(...proof.samples.map((sample) => sample.cpuMs));
        assert.ok(bestCpuMs * CPU_MARGIN < proof.hostFaultWallMs,
            bestCpuMs + ' ms CPU x ' + CPU_MARGIN + ' is not below ' + proof.hostFaultWallMs + ' ms');
    });

    it('halts on a 20 ms clock without storing the busy row and retries freely', function () {
        const proof = blocks('safety');
        assertUsual(proof.usual);
        assert.ok(proof.shortWallMs * 10 < proof.busyCpuMs,
            proof.shortWallMs + ' ms clock is not ten times below ' + proof.busyCpuMs + ' ms CPU');
        assert.match(String(proof.halted.halted), /wall clock of 20 ms/);
        assert.strictEqual(proof.halted.stored.length, 2, 'busy or later contract stored a row');
        assert.deepStrictEqual(proof.halted.stored, proof.usual.stored.slice(0, 2),
            'rows before the halted contract must be whole and usual');
        assert.deepStrictEqual(proof.retried, proof.usual);
    });
});
