/********************************************************************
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
 * EXECUTE through the real VM when the worker that runs contracts under the native
 * depth rule dies in the middle of a run. The handler must reject and write nothing, so
 * the block rolls back, and the retry must write what an undisturbed run writes.
 ********************************************************************/

const assert = require('assert');
const sinon  = require('sinon');
const XChainVM = require('xchain-vm');
const { createMockIndexer, createBaseData } = require('../../../fixtures/mocks');
const { getTestConfig } = require('../../../fixtures/config');
const Execute = require('../../../../src/actions/execute/index.js');

const GAS_SCHEDULE = { VM_BASE: 100, VM_STATE_READ: 100, VM_STATE_WRITE: 1000, VM_STATE_DELETE: 500, VM_ORACLE_READ: 100, VM_CROSSCHAIN_READ: 300,
    VM_ATTEST_REQUEST: 1000, VM_XCALL_REQUEST: 1000, VM_XCALL_CALLBACK: 20000, VM_EMISSION: 500, VM_COMPUTATION: 1, VM_GUARD_GAS_CEILING: 200000 };
// Finishes inside the gas ceiling, and runs for some milliseconds first.
const CODE = "function c(xchain){for(var i=0,n=0;i<3000;i++)n=(n+i)%1000;xchain.state.set('n',String(n));return n;} " +
    "c.meta={name:'Lost Worker',description:'Function-export contract fixture.',version:'1.0.0'}; module.exports=c;";
const WRITES = ['createContractExecution', 'createContractState', 'createContractEmission'];

function buildHandler(vm){
    const config = getTestConfig();
    config['GAS_PRICE'] = '0'; // no fee, so no balance check
    config['NETWORK'] = 'regtest';
    const indexer = createMockIndexer({ config });
    const answers = { getContract: { code: CODE, status_id: 7 }, getStatusString: 'valid', getTokenInfo: { TICK_ID: 1 }, getAddressBalances: {},
        isActionAllowed: true, getContractState: {}, getOracleDataForVM: {}, getCrossChainDataForVM: {}, getPollResultsForVM: { polls: {} },
        getContractStakeDataForVM: {}, createSavepoint: 'sp', releaseSavepoint: undefined, rollbackToSavepoint: undefined };
    for(const [name, answer] of Object.entries(answers)) indexer.indexerDb[name] = sinon.stub().resolves(answer);
    for(const name of WRITES) indexer.indexerDb[name] = sinon.stub().resolves();
    indexer.vm    = vm;
    indexer.hubDb = null;
    return new Execute(indexer);
}

const run = (handler) => {
    const data = createBaseData({ ACTION: 'EXECUTE', CONTRACT_ACTION_INDEX: 5, METHOD: 'default' });
    return handler.parse(['EXECUTE', '5', 'default'], data, null).then(() => data);
};
const written = (handler) => WRITES.map((name) => handler.indexerDb[name].args.map((args) => JSON.stringify(args)));

describe('EXECUTE when the contract worker is lost mid-run @regression @tier1', function () {
    this.timeout(60000);
    let vm;
    beforeEach(function () {
        vm = new XChainVM({ execution: 'subprocess', gasSchedule: GAS_SCHEDULE, gasCeiling: 1000000, limits: { maxCpuTimeMs: 30000, maxMemory: 8,
            maxEmissions: 50, maxStateKeys: 10000, maxStateValueSize: 65536, maxCodeSize: 65536 } });
        vm.beginBlock();
    });
    afterEach(async function () { vm.endBlock(); await vm.shutdown(); });

    for(const signal of ['SIGKILL', 'SIGABRT']) it('rejects, writes nothing, and the retry writes the undisturbed result: ' + signal, async function () {
        const undisturbed = buildHandler(vm);
        assert.strictEqual((await run(undisturbed))['STATUS'], 'valid');
        assert.strictEqual(undisturbed.indexerDb.createContractState.calledOnce, true);

        const worker = vm._deep._child;
        const handler = buildHandler(vm);
        const refused = assert.rejects(run(handler), (e) => e.code === 'EXECUTOR_UNAVAILABLE' && /lost mid-run/.test(e.message));
        while(vm._deep._pending.size === 0) await new Promise((resolve) => setImmediate(resolve));
        process.kill(worker.pid, signal);
        await refused;
        assert.deepStrictEqual(written(handler), [[], [], []]);

        assert.strictEqual((await run(handler))['STATUS'], 'valid');
        assert.deepStrictEqual(written(handler), written(undisturbed));
    });
});
