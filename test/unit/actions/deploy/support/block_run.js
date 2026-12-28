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
 * Runs a block of DEPLOY and EXECUTE through the real handlers, the block loop's own
 * infra-fault guard and a real subprocess VM, and reports the rows it would store.
 ********************************************************************/

'use strict';

const path = require('path');
const { siblingCheckout } = require('../../../../helpers/sibling_checkout.js');
const { rethrowIfInfraFault } = require('../../../../../src/consensus/fault_guard.js');
const { getTestConfig } = require('../../../../fixtures/config');
const deploySuite = require('../../contract/deploy.test/helpers/deploy_suite.js');
const executeSuite = require('../../execute.test/helpers/fixture.js');

const META = "{name:'Block Fixture',description:'A contract used by the block test.',version:'1.0.0'}";
const contract = (body) => 'module.exports = { meta: ' + META + ', run: function () { ' + body + ' } };';

async function runAction(vm, item) {
    if (item.action === 'DEPLOY') {
        const { indexer, actionsCtx, handler } = deploySuite.freshDeploySuite();
        actionsCtx.vm = vm;
        const data = deploySuite.deployData({ BLOCK_TIME: 1900000000 });
        await handler.parse(['0', Buffer.from(item.code).toString('base64'), '100000', ''], data, null);
        return { status: data['STATUS'], rows: indexer.indexerDb.createContractExecution.args };
    }
    const { indexer, actionsCtx, handler } = executeSuite.buildExecute();
    actionsCtx.vm = vm;
    indexer.indexerDb.getContract.resolves({ contract_index: 5, code: item.code, status_id: 1 });
    const data = executeSuite.executeData({ BLOCK_TIME: 1900000000 });
    await handler.parse(['0', '5', 'run', '', '100000'], data, null);
    return { status: data['STATUS'], rows: indexer.indexerDb.createContractExecution.args };
}

// Run the block the way the loop does: a fault the guard rethrows halts it.
async function runBlock(vm, block) {
    vm.beginBlock();
    const stored = [];
    for (const item of block) {
        try {
            stored.push(await runAction(vm, item));
        } catch (e) {
            try { rethrowIfInfraFault(e); } catch (halt) { return { halted: halt.message, stored }; }
            throw e;
        }
    }
    return { halted: null, stored };
}

const vmRoot = () => process.env.XCHAIN_VM_DIR || path.resolve(__dirname, '../../../../../../xchain-vm');
const vmVerdict = () => siblingCheckout(__dirname, vmRoot());

// A node's VM, as the indexer configures it.
function createNode() {
    const XChainVM = require(path.join(vmRoot(), 'src/index.js'));
    return new XChainVM({
        execution: 'subprocess',
        gasSchedule: getTestConfig()['GAS_SCHEDULE'],
        gasCeiling: 1000000,
        limits: {
            maxCpuTimeMs: 30000, maxMemory: 8, maxEmissions: 50,
            maxStateKeys: 10000, maxStateValueSize: 65536, maxCodeSize: 65536
        }
    });
}

module.exports = { META, contract, runBlock, vmRoot, vmVerdict, createNode };
