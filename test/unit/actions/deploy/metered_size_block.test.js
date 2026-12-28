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
 * The real sibling VM is loaded in a child process so a shard that already loaded the
 * vendored native module cannot initialize isolated-vm from a second path.
 ********************************************************************/

'use strict';

const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { siblingCheckout, skipOrFail } = require('../../../helpers/sibling_checkout.js');

const CHILD_SUITE = path.join(__dirname, 'support', 'metered_size_block_child.js');
const MOCHA = require.resolve('mocha/bin/mocha.js');

describe('a block with a contract too large to run once metered @regression @tier1', function () {
    this.timeout(180000);
    let vmRoot;

    before(function () {
        vmRoot = process.env.XCHAIN_VM_DIR || path.resolve(__dirname, '../../../../../xchain-vm');
        if (!skipOrFail(this, siblingCheckout(__dirname, vmRoot), 'the oversize block test')) vmRoot = null;
    });

    it('drives both real-handler scenarios in an isolated VM process', function () {
        const env = Object.assign({}, process.env, { XCHAIN_VM_DIR: vmRoot });
        const run = spawnSync(process.execPath,
            [MOCHA, '--no-config', '--timeout', '60000', CHILD_SUITE],
            { env, encoding: 'utf8', timeout: 150000, maxBuffer: 1024 * 1024 });
        const output = [run.stdout, run.stderr].filter(Boolean).join('\n');
        assert.strictEqual(run.status, 0, output || String(run.error));
        assert.match(output, /2 passing/, output);
    });
});
