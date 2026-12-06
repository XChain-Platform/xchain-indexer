// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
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

const OPTIONAL_CHAIN_GATE = 'vm_lint_optional_chain_heights.VM_LINT_OPTIONAL_CHAIN_ACTIVATION';

let actionsCtx, handler;
function freshSuite() {
    ({ actionsCtx, handler } = freshDeploySuite());
}

async function optsFor(network, coin, blockIndex) {
    actionsCtx.config['NETWORK'] = network;
    actionsCtx.config['COIN']    = coin;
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

    describe('optional-chain deploy-lint gate threading', function () {
        it('is ON for BTC regtest from genesis', async function () {
            const opts = await optsFor('regtest', 'BTC', 0);
            assert.strictEqual(opts.enforceLintOptionalChain, true);
        });

        it('stays OFF for BTC testnet below its v0.21.3 height and turns ON at it', async function () {
            assert.strictEqual((await optsFor('testnet', 'BTC', 155000)).enforceLintOptionalChain, false);
            assert.strictEqual((await optsFor('testnet', 'BTC', 155001)).enforceLintOptionalChain, true);
        });

        it('follows the registry mainnet row for BTC at height 10000000', async function () {
            const opts = await optsFor('mainnet', 'BTC', 10000000);
            assert.strictEqual(opts.enforceLintOptionalChain,
                gateRegistry.activeAt(OPTIONAL_CHAIN_GATE, 'mainnet', 'BTC', 10000000, null));
        });
    });
});
