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
 *
 **********************************************************************
 * A block holding a contract too large to run once metered neither halts nor splits.
 *
 * Runs a block of DEPLOY and EXECUTE through the real handlers, the block loop's own
 * infra-fault guard and a real subprocess VM, on two nodes, and compares the rows each
 * would store. One node also loses its VM worker mid-block, as a host short of memory does:
 * it halts there, stores nothing for that run and stores the same rows when it tries again.
 ********************************************************************/

'use strict';

const assert = require('assert');
const { skipOrFail } = require('../../../../helpers/sibling_checkout.js');
const { META, contract, runBlock, vmVerdict, createNode } = require('./block_run.js');

const ONE = contract('return 1;');

// Each function grows by hundreds of characters once metered, more the deeper it stands, so
// this 54 KB source passes the deploy lint and is then over the metered size limit.
const DEPTH = 25;
const OVERSIZE = 'module.exports = { meta: ' + META + ', run: function () { return 1; ' +
    'function f(){'.repeat(DEPTH) + 'a<b;' + '()=>1;'.repeat(9000) + '}'.repeat(DEPTH) + ' } };';

const REFUSAL = 'invalid: CODE_ENCODING (contract needs more than 250000 gas to load)';
const BLOCK = [
    { action: 'DEPLOY', code: ONE },
    { action: 'DEPLOY', code: OVERSIZE },
    { action: 'EXECUTE', code: ONE },
    // A contract stored before the rule reaches EXECUTE without a deploy check.
    { action: 'EXECUTE', code: OVERSIZE },
    { action: 'EXECUTE', code: ONE },
];

// Abort the worker that runs the node's contracts from outside while its next run is in flight.
function loseWorkerOnNextRun(vm) {
    const executor = vm._deep;
    executor.execute = function (opts) {
        delete this.execute;
        const run = this.execute(opts);
        assert.strictEqual(this._child.kill('SIGABRT'), true, 'no worker was lost, so the test proved nothing');
        return run;
    };
}

describe('a block with a contract too large to run once metered @regression @tier1', function () {
    this.timeout(60000);
    const nodes = [];

    function node() {
        const vm = createNode();
        nodes.push(vm);
        return vm;
    }

    before(function () {
        skipOrFail(this, vmVerdict(), 'the oversize block test');
    });

    afterEach(async function () {
        await Promise.all(nodes.splice(0).map((vm) => vm.shutdown()));
    });

    it('refuses the deploy, records the execute as out of resource and finishes the block', async function () {
        const vm = node();
        assert.deepStrictEqual(vm.validateSyntax(OVERSIZE), { valid: true }, 'the source must pass the deploy lint');
        const { halted, stored } = await runBlock(vm, BLOCK);
        assert.strictEqual(halted, null, 'the block halted: ' + halted);
        assert.deepStrictEqual(stored.map((s) => s.status),
            ['valid', REFUSAL, 'valid', 'out_of_resource', 'valid']);
    });

    it('stores the same rows on every node, one that loses its worker and tries the block again included', async function () {
        const healthy = await runBlock(node(), BLOCK);
        const short = node();
        assert.deepStrictEqual(await runBlock(short, BLOCK), healthy);
        loseWorkerOnNextRun(short);
        const halted = await runBlock(short, BLOCK);
        assert.match(halted.halted, /lost mid-run/);
        assert.deepStrictEqual(halted.stored, []);
        assert.deepStrictEqual(await runBlock(short, BLOCK), healthy);
    });
});
