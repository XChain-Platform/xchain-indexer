// Copyright (c) 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const Utility = require('../../../../src/utility.js');
const registry = require('../../../../src/consensus/gate_registry.js');
const Deploy = require('../../../../src/actions/deploy/index.js');
const { sourceGas } = require('xchain-vm/src/metering/source_price.js');
const {
    VALID_CODE, VALID_CODE_B64, baseManifest, deployData, freshDeploySuite,
} = require('../contract/deploy.test/helpers/deploy_suite.js');
const {
    constructorBudgetActive,
    constructorQuoteAmounts,
    paidConstructorBudget,
} = require('../../../../src/actions/execute/native_metered_gas.js');

const GATE = 'vm_allocation_meter_activation.VM_ALLOCATION_METER_ACTIVATION';

describe('DEPLOY constructor payment budget @regression @tier1', function () {
    const util = new Utility();

    it('starts on the source-price height for every public chain and nowhere below it', function () {
        for(const network of ['mainnet', 'testnet']){
            for(const coin of ['BTC', 'LTC', 'DOGE']){
                const start = registry.get(GATE)[coin + ':' + network];
                const holder = { config: { NETWORK: network, COIN: coin } };
                assert.strictEqual(constructorBudgetActive(holder, start - 1), false,
                    coin + ':' + network + ':below');
                assert.strictEqual(constructorBudgetActive(holder, start), true,
                    coin + ':' + network + ':at');
                assert.strictEqual(constructorBudgetActive(holder, start + 1), true,
                    coin + ':' + network + ':above');
            }
        }
    });

    it('computes the least, chosen-limit and ceiling quote exactly once from gas units', function () {
        assert.deepStrictEqual(constructorQuoteAmounts(util, {
            leastGas: 1200, chosenGas: 99, ceilingGas: 250000, gasPrice: '0.00001',
        }), {
            leastGasCost: 1200,
            leastXchainFee: '0.012',
            constructorGasLimit: 99,
            constructorLimitGasCost: 1299,
            constructorLimitXchainFee: '0.01299',
            constructorGasCeiling: 250000,
            constructorCeilingGasCost: 251200,
            constructorCeilingXchainFee: '2.512',
        });
    });

    it('uses only XCHAIN held above base and source and clamps at the chosen wire limit', function () {
        const common = {
            util, gasPrice: '0.00001', leastGas: 1200, sourceGas: 200,
            ceilingGas: 250000, selectedGas: 100, feePaymentMode: 2, tickId: 7,
        };
        assert.deepStrictEqual(paidConstructorBudget({ ...common, balances: { 7: '0.00099' } }), {
            constructorGas: 99, vmGasCeiling: 299,
        });
        assert.deepStrictEqual(paidConstructorBudget({ ...common, balances: { 7: '999' } }), {
            constructorGas: 100, vmGasCeiling: 300,
        });
    });

    it('inverts native payment at the validator lower edge like metered EXECUTE', function () {
        const common = {
            util, gasPrice: '0.00001', leastGas: 1200, sourceGas: 200,
            ceilingGas: 250000, selectedGas: 100, feePaymentMode: 1,
            nativePayment: { minAcceptableAmount: '0.01140000' },
        };
        assert.deepStrictEqual(paidConstructorBudget({
            ...common, nativePayment: { ...common.nativePayment, nativeCoinAmount: '0.01234050' },
        }), { constructorGas: 99, vmGasCeiling: 299 });
        assert.deepStrictEqual(paidConstructorBudget({
            ...common, nativePayment: { ...common.nativePayment, nativeCoinAmount: '99' },
        }), { constructorGas: 100, vmGasCeiling: 300 });
    });

    it('deducts source gas recovered after a deferred native assembler payment', function () {
        assert.deepStrictEqual(paidConstructorBudget({
            util, gasPrice: '0.00001', leastGas: 1000, sourceGas: 200,
            sourcePrepaid: false, ceilingGas: 250000, selectedGas: 100,
            feePaymentMode: 1,
            nativePayment: { minAcceptableAmount: '0.00950000', nativeCoinAmount: '0.01235000' },
        }), { constructorGas: 100, vmGasCeiling: 300 });
    });

    async function publish({ mode, budget, needed }){
        const { indexer, actionsCtx } = freshDeploySuite();
        actionsCtx.actionExecute = { processEmission: sinon.stub().resolves() };
        indexer.config.GAS_PRICE = '0.00001';
        const source = sourceGas(VALID_CODE);
        const base = indexer.util.vmGasCost(indexer.config.GAS_SCHEDULE,
            'DEPLOY_INLINE', Buffer.byteLength(VALID_CODE, 'utf8'));
        const least = base + source;
        const held = indexer.util.bcmul(least + budget, indexer.config.GAS_PRICE, 8);
        indexer.indexerDb.getAddressBalances.resolves({ 1: held });
        actionsCtx.vm.readManifest.resolves({
            success: true, manifest: baseManifest(true), error: null, sourceGas: source,
        });
        actionsCtx.vm.execute.callsFake(async options => {
            const enough = options.gasCeiling >= source + needed;
            return {
                success: enough,
                error: enough ? null : 'out_of_gas',
                gasUsed: enough ? source + needed : options.gasCeiling,
                stateChanges: [{ key: 'ready', value: true }],
                stateDeletes: [],
                emittedActions: enough ? [] : [{ action: 'SEND', params: ['TOKEN', '1', 'address'] }],
            };
        });
        indexer.util.detectFeePaymentMode = () => mode;
        if(mode === 'native'){
            sinon.stub(indexer.util, 'validateNativeCoinFee').resolves({
                valid: true,
                nativeCoinAmount: String(least + budget),
                minAcceptableAmount: String(least),
                nativeCoin: 'BTC', oracleRound: 9,
            });
        }
        const data = deployData({ TX_OUTPUTS: mode === 'native' ? [{ value: '1' }] : [] });
        await new Deploy(actionsCtx).parse(['0', VALID_CODE_B64, String(needed), 'init'], data, null);
        return { indexer, actionsCtx, data, source, base, least };
    }

    for(const mode of ['xchain', 'native']){
        it(mode + ' payment gives one unit less no work and exact or extra payment succeeds', async function () {
            const least = await publish({ mode, budget: 0, needed: 1 });
            assert.strictEqual(least.actionsCtx.vm.execute.lastCall.args[0].gasCeiling, least.source);
            assert.match(least.data.STATUS, /out_of_resource|invalid|failed/);
            assert.strictEqual(least.indexer.indexerDb.createContractState.callCount, 0);
            assert.strictEqual(least.actionsCtx.actionExecute.processEmission.callCount, 0);

            const short = await publish({ mode, budget: 99, needed: 100 });
            assert.strictEqual(short.actionsCtx.vm.execute.lastCall.args[0].gasCeiling, short.source + 99);
            assert.match(short.data.STATUS, /out_of_resource|invalid|failed/);
            assert.strictEqual(short.indexer.indexerDb.createContractState.callCount, 0);
            assert.strictEqual(short.actionsCtx.actionExecute.processEmission.callCount, 0);

            const exact = await publish({ mode, budget: 100, needed: 100 });
            assert.strictEqual(exact.actionsCtx.vm.execute.lastCall.args[0].gasCeiling, exact.source + 100);
            assert.strictEqual(exact.data.STATUS, 'valid');
            assert.strictEqual(exact.indexer.indexerDb.createContractState.callCount, 1);

            const extra = await publish({ mode, budget: 101, needed: 100 });
            assert.strictEqual(extra.actionsCtx.vm.execute.lastCall.args[0].gasCeiling, extra.source + 100);
            assert.strictEqual(extra.data.STATUS, 'valid');
        });
    }

    it('reserves no more native batch payment than the chosen wire limit quote', async function () {
        const run = await publish({ mode: 'native', budget: 1000, needed: 100 });
        const fees = run.indexer.util.validateNativeCoinFee.firstCall.args[1];
        assert.strictEqual(String(fees.NATIVE_FEE_BUDGET_AMOUNT),
            String(run.indexer.util.bcmul(run.least + 100,
                run.indexer.config.GAS_PRICE, 8)));
    });
});
