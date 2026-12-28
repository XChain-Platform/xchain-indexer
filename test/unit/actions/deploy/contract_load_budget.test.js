'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const Deploy = require('../../../../src/actions/deploy/index.js');
const registry = require('../../../../src/consensus/gate_registry.js');
const XChainVM = require('xchain-vm');
const { probeContractLoad, exceededLoadBudget } =
    require('../../../../src/actions/contract_load_budget.js');
const {
    baseManifest, deployData, freshDeploySuite,
} = require('../contract/deploy.test/helpers/deploy_suite.js');

const GATE = 'vm_native_depth_activation.VM_NATIVE_DEPTH_ACTIVATION';

function source(tokens){
    return 'module.exports={meta:{name:"Budget",description:"load budget",version:"1"},run:function(){return 1}};' +
        ';'.repeat(tokens);
}

function configure(height, executeResult){
    const suite = freshDeploySuite();
    suite.indexer.config.NETWORK = 'mainnet';
    suite.indexer.config.COIN = 'BTC';
    suite.indexer.config.CHAIN = 'BTC';
    suite.indexer.util.config = suite.indexer.config;
    suite.actionsCtx.vm.execute.resolves(executeResult);
    suite.actionsCtx.vm.readManifest.resolves({
        success: true, manifest: baseManifest(false), error: null,
    });
    return {
        ...suite,
        data: deployData({ BLOCK_INDEX: height, BLOCK_TIME: 1900000000 }),
    };
}

describe('DEPLOY contract load budget @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('refuses a 24,000-token source that cannot load in 250,000 gas before manifest admission', async function () {
        const start = registry.get(GATE)['BTC:mainnet'];
        const ctx = configure(start, {
            success: false, gasUsed: 250000,
            error: 'out_of_gas: used 250001 of 250000', emittedActions: [],
        });
        const code = source(24000);

        await new Deploy(ctx.actionsCtx).parse([
            '0', Buffer.from(code).toString('base64'), '250000', '',
        ], ctx.data, null);

        assert.strictEqual(ctx.data.STATUS,
            'invalid: CODE_ENCODING (contract needs more than 250000 gas to load)');
        assert.strictEqual(ctx.actionsCtx.vm.execute.callCount, 1);
        assert.strictEqual(ctx.actionsCtx.vm.execute.firstCall.args[0].gasCeiling, 250000);
        assert.strictEqual(ctx.actionsCtx.vm.readManifest.callCount, 0);
        assert.strictEqual(ctx.indexer.indexerDb.createDebit.callCount, 0);
    });

    it('accepts a 15,000-token source that loads inside the 250,000 gas budget', async function () {
        const start = registry.get(GATE)['BTC:mainnet'];
        const ctx = configure(start, {
            success: true, gasUsed: 190000, returnValue: '{}',
            stateChanges: [], stateDeletes: [], emittedActions: [],
        });
        const code = source(15000);

        await new Deploy(ctx.actionsCtx).parse([
            '0', Buffer.from(code).toString('base64'), '250000', '',
        ], ctx.data, null);

        assert.strictEqual(ctx.data.STATUS, 'valid');
        assert.strictEqual(ctx.actionsCtx.vm.execute.firstCall.args[0].gasCeiling, 250000);
        assert.strictEqual(ctx.actionsCtx.vm.readManifest.callCount, 1);
    });

    it('does not run the new probe or move the verdict one block below activation', async function () {
        const start = registry.get(GATE)['BTC:mainnet'];
        const ctx = configure(start - 1, {
            success: false, gasUsed: 250000,
            error: 'out_of_gas: used 250001 of 250000', emittedActions: [],
        });
        const code = source(24000);

        await new Deploy(ctx.actionsCtx).parse([
            '0', Buffer.from(code).toString('base64'), '250000', '',
        ], ctx.data, null);

        assert.strictEqual(ctx.data.STATUS, 'valid');
        assert.strictEqual(ctx.actionsCtx.vm.execute.callCount, 0);
        assert.strictEqual(ctx.actionsCtx.vm.readManifest.callCount, 1);
    });

    it('measures the real 15,000 to 24,000 token border with gas alone', async function () {
        const suite = freshDeploySuite();
        const config = suite.indexer.config;
        config.NETWORK = 'mainnet';
        config.COIN = 'BTC';
        config.CHAIN = 'BTC';
        const vm = new XChainVM({
            execution: 'in-process',
            gasSchedule: config.GAS_SCHEDULE,
            gasCeiling: 1000000,
            limits: {
                maxCpuTimeMs: 30000, maxMemory: 8, maxEmissions: 50,
                maxStateKeys: 10000, maxStateValueSize: 65536, maxCodeSize: 65536,
            },
        });
        const actions = { vm, indexerDb: suite.indexer.indexerDb };
        const data = {
            ACTION_INDEX: 9,
            BLOCK_INDEX: registry.get(GATE)['BTC:mainnet'],
            BLOCK_TIME: 1798761600,
        };
        try {
            const small = await probeContractLoad(actions, config, data, source(15000), 250000, 9);
            const edge = await probeContractLoad(actions, config, data, source(24000), 250000, 9);
            const guardFit = await probeContractLoad(actions, config, data, source(20000), 200000, 9);
            const guardOver = await probeContractLoad(actions, config, data, source(21000), 200000, 9);
            assert.strictEqual(small.success, true);
            assert.strictEqual(edge.gasUsed, 250000);
            assert.strictEqual(exceededLoadBudget(edge), true);
            assert.strictEqual(guardFit.success, true);
            assert.strictEqual(guardOver.gasUsed, 200000);
            assert.strictEqual(exceededLoadBudget(guardOver), true);
        } finally {
            if(typeof vm.shutdown === 'function') await vm.shutdown();
        }
    });
});
