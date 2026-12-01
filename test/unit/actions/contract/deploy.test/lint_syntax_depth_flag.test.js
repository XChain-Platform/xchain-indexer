// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon  = require('sinon');
const { VALID_CODE_B64, makeVm, deployData, freshDeploySuite } = require('./helpers/deploy_suite.js');

const Deploy = require('../../../../../src/actions/deploy/index.js');
const gateRegistry = require('../../../../../src/consensus/gate_registry');

const SYNTAX_DEPTH_GATE = 'vm_lint_syntax_depth_heights.VM_LINT_SYNTAX_DEPTH_ACTIVATION';

let actionsCtx, handler;
function freshSuite() {
    ({ actionsCtx, handler } = freshDeploySuite());
}

async function optsFor(network, blockIndex) {
    actionsCtx.config['NETWORK'] = network;
    actionsCtx.config['COIN']    = 'BTC';
    const vm = makeVm();
    actionsCtx.vm = vm;
    handler = new Deploy(actionsCtx);
    const data = deployData({ FORMAT: 0, BLOCK_INDEX: blockIndex });
    await handler.parse(['0', VALID_CODE_B64, String(blockIndex || 100), ''], data, null);
    return vm.validateSyntax.firstCall.args[1];
}

describe('Deploy (DEPLOY) @regression @tier2', function () {
    beforeEach(freshSuite);
    afterEach(function () { sinon.restore(); });

    describe('syntax-depth deploy-lint gate threading', function () {
        it('passes enforceLintSyntaxDepth true on regtest from genesis', async function () {
            assert.strictEqual((await optsFor('regtest', 0)).enforceLintSyntaxDepth, true);
        });

        it('passes enforceLintSyntaxDepth by the registry on mainnet and false on testnet below its v0.24.0 height', async function () {
            // The v0.24.0 cut arms BTC:testnet at 156908; the fixture is a BTC indexer.
            assert.strictEqual((await optsFor('testnet', 156907)).enforceLintSyntaxDepth, false);
            assert.strictEqual((await optsFor('testnet', 156908)).enforceLintSyntaxDepth, true);
            assert.strictEqual((await optsFor('mainnet', 9999999998)).enforceLintSyntaxDepth,
                gateRegistry.activeAt(SYNTAX_DEPTH_GATE, 'mainnet', 'BTC', 9999999998, null));
        });
    });
});
