'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md.

const assert = require('assert');
const fees = require('../../../../src/actions/execute/fees.js');
const runVm = require('../../../../src/actions/execute/run_vm.js');
const settle = require('../../../../src/actions/execute/settle.js');
const Batch = require('../../../../src/actions/batch/index.js');
const Utility = require('../../../../src/utility.js');
const { makeUtil: makeQuoteUtil, makeDb: makeQuoteDb, makeCtx: makeQuoteCtx, FEE_DEST } =
    require('../../fees/fee_quote.test/helpers/quote_ctx.js');

const GAS_CEILING = 1000000;
const TICK_ID = 7;
const ENV = 'XC_EXECUTE_NATIVE_METERED_GAS_REGTEST_ACTIVATION';

function makeHandler(options){
    const { mode, paid } = options;
    const minAcceptableAmount = options.minAcceptableAmount || '0.00950000';
    const util = new Utility();
    const required = [];
    const debits = [];
    util.detectFeePaymentMode = () => mode;
    util.validateNativeCoinFee = async (data, fee) => {
        required.push(util.bcformat(fee.AMOUNT, 8));
        return util.bcgte(paid, minAcceptableAmount)
            ? { valid: true, nativeCoinAmount: paid, nativeCoin: options.coin || 'LTC', oracleRound: 3,
                minAcceptableAmount }
            : { valid: false, error: 'underpaid' };
    };
    util.processTransactionLedgerChanges = async (db, data, credits, rows) => debits.push(...rows);
    util.getTickersList = () => [];
    util.getAddressesList = () => ({});
    util.addAddressTicker = () => {};
    const handler = {
        required, debits, util,
        config: {
            GAS_SCHEDULE: { VM_EXECUTE_BASE: 1000, VM_STATE_READ: 100 },
            GAS_PRICE: '0.00001', GAS: 'XCHAIN', CHAIN: options.coin || 'LTC',
            NETWORK: options.network || 'regtest', COIN: options.coin || 'LTC',
        },
        actions: {
            protocolChanges: { isEnabled: async () => false },
            vm: options.vmGas == null ? null : { execute: async (vmOptions) => {
                const exhausted = options.vmGas > vmOptions.gasCeiling;
                return {
                    success: !exhausted,
                    gasUsed: exhausted ? vmOptions.gasCeiling : options.vmGas,
                    error: exhausted ? 'out_of_gas' : null,
                    returnValue: exhausted ? null : 'ok',
                    stateChanges: [], stateDeletes: [], emittedActions: [],
                };
            } },
        },
        decoderDb: {},
        indexerDb: {
            getTokenInfo: async () => ({ TICK_ID }),
            getAddressBalances: async () => ({ [TICK_ID]: options.balance || '100' }),
            getContractState: async () => ({}),
            getOracleDataForVM: async () => ({}),
            getCrossChainDataForVM: async () => ({}),
            getPollResultsForVM: async () => ({}),
            getContractStakeRowCountForVM: async () => 0,
            getContractStakeDataForVM: async () => ({}),
            getTransactionPaymentsForVM: async () => [],
            createSavepoint: async (name) => name,
            releaseSavepoint: async () => {},
            rollbackToSavepoint: async () => {},
            createContractExecution: async () => {},
            createFeeRecord: async () => {},
            updateBalances: async () => {},
            updateTokens: async () => {},
        },
        mapper: { createMappings: async () => {} },
    };
    return handler;
}

function makeCtx(options = {}){
    return {
        data: {
            SOURCE: 'caller', BLOCK_INDEX: options.blockIndex == null ? 9 : options.blockIndex,
            BLOCK_TIME: 1000, ACTION_INDEX: 10, CONTRACT_ACTION_INDEX: 2,
            METHOD: 'run', METHOD_PARAMS: '', TX_HASH: 'tx', TX_VOUT: 0, TX_OUTPUTS: [],
            ...(options.inBatch ? { BATCH_POSITION: 0 } : {}),
        },
        error: null, skipFee: false, feePaymentMode: 2, tokenInfo: null,
        gasCost: null, fee: null, balances: null, paidGasCeiling: null,
        gasUsed: 500000, execCeiling: GAS_CEILING, nestedGasUnused: 0,
        vmError: null, emittedCount: 0,
        contractInfo: options.vmGas == null ? null : { code: 'module.exports = function(){};' },
    };
}

async function charge(options){
    const before = process.env[ENV];
    if(options.active) process.env[ENV] = '0';
    else delete process.env[ENV];
    try {
        const handler = makeHandler(options);
        const ctx = makeCtx(options);
        await fees.chargeGasFee.call(handler, ctx, { GAS_CEILING });
        return { handler, ctx };
    } finally {
        if(before === undefined) delete process.env[ENV];
        else process.env[ENV] = before;
    }
}

async function quoteExecute({ quoteBlock, mineBlock, vmGas, exact }){
    const quoteUtil = makeQuoteUtil('LTC', FEE_DEST);
    quoteUtil.config['NETWORK'] = 'testnet';
    const xchainFee = quoteUtil.bcformat(quoteUtil.bcmul(vmGas, quoteUtil.config['GAS_PRICE'], 8), 8);
    const quoted = makeQuoteCtx(quoteUtil, makeQuoteDb({
        prices: { 'XCHAIN/USD': '1.00000000', 'LTC/USD': '1.00000000' },
        blockIndex: quoteBlock,
    }), { dryRun: { xchainFee } });
    const quote = await quoted.ctx.computeFeeQuote.call(quoted.ctx, {
        action: 'EXECUTE', params: ['0', 'contract1', 'run'], source: 'caller',
    }, exact);
    const executed = await charge({
        mode: 'native', paid: quote.requiredFeeNative, network: 'testnet', coin: 'LTC',
        blockIndex: mineBlock, vmGas,
    });
    await runVm.runVmExecution.call(executed.handler, executed.ctx, { GAS_CEILING });
    await settle.settleExecution.call(executed.handler, executed.ctx);
    return { quote, quoted, executed };
}

async function batchCeiling(network, blockIndex){
    const charged = makeHandler({ mode: 'native', paid: '0.01000000', network, coin: 'LTC' });
    charged.config['ADDRESS'] = { FEE_DESTINATION: 'fee-destination' };
    charged.config['FEE_TOLERANCE_MIN'] = '0.95';
    charged.config['FEE_TOLERANCE_MAX'] = '1.10';
    charged.config['ORACLE_MAX_PRICE_AGE_SECONDS'] = 1800;
    charged.util.config = charged.config;
    charged.util.validateNativeCoinFee = Utility.prototype.validateNativeCoinFee;
    let leg = null;
    const actionsSeen = [];
    let nextActionIndex = 10;
    charged.indexerDb.createBatch = async () => {};
    charged.indexerDb.isActionAllowed = async () => true;
    charged.indexerDb.createActionIndex = async () => nextActionIndex++;
    charged.indexerDb.getLatestPrice = async () => ({
        price: '1.00000000', roundNumber: 7, block_timestamp: 1000,
    });
    const actions = {
        config: charged.config,
        util: charged.util,
        mapper: charged.mapper,
        decoderDb: charged.decoderDb,
        indexerDb: charged.indexerDb,
        protocolChanges: { isEnabled: async (name) => [
            'BROADCAST', 'EXECUTE', 'BATCH_SUBACTION_NORMALIZATION', 'BATCH_ISSUANCE_LIMITS',
        ].includes(name) },
        isBatchProbeForbiddenSubAction: () => false,
        processAction: async (action, params, data) => {
            actionsSeen.push(action);
            if(action !== 'EXECUTE'){
                data['STATUS'] = 'valid';
                return;
            }
            const ctx = makeCtx({ blockIndex, inBatch: true });
            ctx.data = data;
            await fees.chargeGasFee.call(charged, ctx, { GAS_CEILING });
            data['STATUS'] = ctx.error || 'valid';
            leg = { action, params, ctx };
        },
    };
    const data = {
        ACTION: 'BATCH', FORMAT: 0, SOURCE: 'caller', BLOCK_INDEX: blockIndex,
        BLOCK_TIME: 1000, ACTION_INDEX: 1,
        TX_DATA: 'BATCH|0|BROADCAST|0|hello;EXECUTE|0|7|claim',
        TX_OUTPUTS: [{ address: 'fee-destination', value: '1.00000000' }],
    };
    await new Batch(actions).parse(['0'], data, null);
    return { data, leg, actionsSeen };
}

describe('EXECUTE native metered gas gate @regression @tier1', function () {
    it('keeps the native base fee and verdict before activation', async function () {
        const { handler, ctx } = await charge({ active: false, mode: 'native', paid: '0.01000000' });
        assert.strictEqual(ctx.error, null);
        assert.strictEqual(ctx.gasCost, 1000);
        assert.strictEqual(handler.util.bcformat(ctx.fee, 8), '0.01000000');
        assert.deepStrictEqual(handler.required, ['0.01000000']);
        assert.strictEqual(ctx.paidGasCeiling, null);
    });

    it('lets a base-fee output buy enough budget for a cheap call', async function () {
        for(const coin of ['LTC', 'DOGE']){
            const { handler, ctx } = await charge({
                active: true, mode: 'native', paid: '0.01000000', coin,
            });
            assert.strictEqual(ctx.error, null, coin);
            assert.strictEqual(ctx.gasCost, 1000, coin);
            assert.strictEqual(ctx.paidGasCeiling, 1052, coin);
            assert.strictEqual(handler.util.bcformat(ctx.fee, 8), '0.01000000', coin);
            assert.deepStrictEqual(handler.required, ['0.01000000'], coin);
        }
    });

    it('caps the exact-quote probe output before converting it to a native number', async function () {
        const { ctx } = await charge({
            active: true,
            mode: 'native',
            coin: 'BTC',
            paid: '21000000.00000000',
            minAcceptableAmount: '0.00000016',
        });
        assert.strictEqual(ctx.error, null);
        assert.strictEqual(ctx.paidGasCeiling, GAS_CEILING);
    });

    it('returns an exact EXECUTE quote at a high Bitcoin price', async function () {
        const activation = 169381;
        const quoteUtil = makeQuoteUtil('BTC', FEE_DEST);
        quoteUtil.config['NETWORK'] = 'testnet';
        const quoted = makeQuoteCtx(quoteUtil, makeQuoteDb({
            prices: { 'XCHAIN/USD': '1.00000000', 'BTC/USD': '60000.00000000' },
            blockIndex: activation,
        }));
        quoted.ctx.dryRunAction = async () => {
            const { ctx } = await charge({
                active: true, mode: 'native', coin: 'BTC', network: 'testnet',
                blockIndex: activation, paid: '21000000.00000000', minAcceptableAmount: '0.00000016',
            });
            return { blockIndex: activation, blockTime: 1000,
                status: ctx.error || 'valid', error: null, xchainFee: '0.01000000' };
        };
        const quote = await quoted.ctx.computeFeeQuote.call(quoted.ctx, {
            action: 'EXECUTE', params: ['0', 'contract1', 'run'], source: 'caller',
        }, true);
        assert.strictEqual(quote.status, 'valid');
        assert.strictEqual(quote.valid, true);
        assert.strictEqual(quote.noVerdict, undefined);
        assert.strictEqual(quote.requiredFeeSatsExact, '20');
        assert.strictEqual(quote.minAcceptable, '0.00000019');

        const paid = await charge({
            active: true, mode: 'native', coin: 'BTC', network: 'testnet', blockIndex: activation,
            paid: quote.requiredFeeNative, minAcceptableAmount: quote.minAcceptable,
        });
        assert.strictEqual(paid.ctx.error, null);
        assert.strictEqual(paid.ctx.paidGasCeiling, 1052);
    });

    it('keeps the fee when a native-paid run exhausts its bought budget', async function () {
        const { handler, ctx } = await charge({ active: true, mode: 'native', paid: '0.47500000' });
        assert.strictEqual(ctx.error, null);
        assert.strictEqual(ctx.paidGasCeiling, 50000);
        ctx.contractInfo = null;
        await runVm.runVmExecution.call(handler, ctx, { GAS_CEILING });
        ctx.vmFailed = true;
        ctx.vmError = 'out_of_gas';
        ctx.vmStatus = 'out_of_gas';
        ctx.gasUsed = 50001;
        await settle.settleExecution.call(handler, ctx);
        assert.strictEqual(ctx.data.STATUS, 'out_of_resource');
        assert.strictEqual(ctx.gasBilled, 50000);
        assert.strictEqual(ctx.data.NATIVE_COIN_AMOUNT, '0.47500000');
        assert.deepStrictEqual(handler.debits, [], 'native payment never debits the GAS ledger');
    });

    it('settles when the bought native gas budget covers the run', async function () {
        const { handler, ctx } = await charge({ active: true, mode: 'native', paid: '0.57000000' });
        assert.strictEqual(ctx.paidGasCeiling, 60000);
        ctx.execCeiling = ctx.paidGasCeiling;
        ctx.gasUsed = 50000;
        await settle.settleExecution.call(handler, ctx);
        assert.strictEqual(ctx.data.STATUS, 'valid');
        assert.strictEqual(ctx.gasBilled, 50000);
        assert.strictEqual(ctx.data.NATIVE_COIN_AMOUNT, '0.57000000');
    });

    it('limits ledger-paid execution to the gas its starting balance buys', async function () {
        const { handler, ctx } = await charge({ active: true, mode: 'xchain', paid: '0' });
        assert.strictEqual(ctx.error, null);
        assert.strictEqual(ctx.feePaymentMode, 2);
        assert.strictEqual(ctx.gasCost, 1000);
        assert.strictEqual(handler.util.bcformat(ctx.fee, 8), '0.01000000');
        assert.deepStrictEqual(handler.required, []);
        assert.strictEqual(ctx.paidGasCeiling, 1000000);
        ctx.gasUsed = 500000;
        await settle.settleExecution.call(handler, ctx);
        assert.strictEqual(ctx.gasBilled, 500000);
        assert.strictEqual(handler.util.bcformat(handler.debits[0][1], 8), '5.00000000');
    });

    it('floors a small XCHAIN balance to an exact bought-gas ceiling', async function () {
        for(const coin of ['BTC', 'LTC', 'DOGE']){
            const { ctx } = await charge({
                active: true, mode: 'xchain', paid: '0', balance: '0.01234999', coin,
            });
            assert.strictEqual(ctx.error, null, coin);
            assert.strictEqual(ctx.paidGasCeiling, 1234, coin);
        }
    });

    it('confirms legacy BTC XCHAIN runs received 1M gas while settlement capped the debit', async function () {
        const { handler, ctx } = await charge({
            active: false, mode: 'xchain', paid: '0', balance: '0.01000000',
            coin: 'BTC', network: 'mainnet', blockIndex: 982271, vmGas: GAS_CEILING,
        });
        assert.strictEqual(ctx.paidGasCeiling, null);
        await runVm.runVmExecution.call(handler, ctx, { GAS_CEILING });
        assert.strictEqual(ctx.execCeiling, GAS_CEILING);
        await settle.settleExecution.call(handler, ctx);
        assert.strictEqual(ctx.gasBilled, GAS_CEILING);
        assert.strictEqual(handler.util.bcformat(handler.debits[0][1], 8), '0.01000000');
    });

    it('rechecks the mining height after quoting: a legacy quote funds a small call but a large call pays and exhausts', async function () {
        const activation = 5206635;
        const small = await quoteExecute({
            quoteBlock: activation - 1, mineBlock: activation, vmGas: 1000, exact: false,
        });
        assert.strictEqual(small.quoted.calls.dryRuns, 0);
        assert.strictEqual(small.quote.staticQuote, true);
        assert.strictEqual(small.quote.requiredFeeNative, '0.01000000');
        assert.strictEqual(small.executed.ctx.paidGasCeiling, 1052);
        assert.strictEqual(small.executed.ctx.data.STATUS, 'valid');
        assert.strictEqual(small.executed.ctx.data.NATIVE_COIN_AMOUNT, '0.01000000');

        const large = await quoteExecute({
            quoteBlock: activation - 1, mineBlock: activation, vmGas: 50000, exact: false,
        });
        assert.strictEqual(large.quoted.calls.dryRuns, 0);
        assert.strictEqual(large.quote.requiredFeeNative, '0.01000000');
        assert.strictEqual(large.executed.ctx.paidGasCeiling, 1052);
        assert.strictEqual(large.executed.ctx.data.STATUS, 'out_of_resource');
        assert.strictEqual(large.executed.ctx.gasBilled, 1052);
        assert.strictEqual(large.executed.ctx.data.NATIVE_COIN_AMOUNT, '0.01000000');
        assert.deepStrictEqual(large.executed.handler.debits, []);
    });

    it('an activated exact quote funds the same small and large calls through the real execution phases', async function () {
        const activation = 5206635;
        for(const vmGas of [1000, 50000]){
            const result = await quoteExecute({
                quoteBlock: activation, mineBlock: activation, vmGas, exact: true,
            });
            assert.strictEqual(result.quoted.calls.dryRuns, 1, String(vmGas));
            assert.strictEqual(result.quote.gasSafetyMarginPercent, 20, String(vmGas));
            assert.ok(result.executed.ctx.paidGasCeiling >= vmGas, String(vmGas));
            assert.strictEqual(result.executed.ctx.data.STATUS, 'valid', String(vmGas));
            assert.strictEqual(result.executed.ctx.data.NATIVE_COIN_AMOUNT,
                result.quote.requiredFeeNative, String(vmGas));
        }
    });

    it('caps a BATCH EXECUTE at its base-fee share while dispatching every leg on active testnet and mainnet', async function () {
        const cases = [
            { network: 'testnet', blockIndex: 5206634, expected: null },
            { network: 'testnet', blockIndex: 5206635, expected: 1052 },
            { network: 'mainnet', blockIndex: 0, expected: 1052 },
        ];
        for(const row of cases){
            const batched = await batchCeiling(row.network, row.blockIndex);
            assert.strictEqual(batched.data.STATUS, 'valid', JSON.stringify(row));
            assert.deepStrictEqual(batched.actionsSeen, ['BROADCAST', 'EXECUTE'], JSON.stringify(row));
            assert.ok(batched.leg, JSON.stringify(row));
            assert.strictEqual(batched.leg.ctx.error, null, JSON.stringify(row));
            assert.strictEqual(batched.leg.ctx.data['NATIVE_COIN_AMOUNT'], '0.01000000', JSON.stringify(row));
            assert.strictEqual(batched.leg.ctx.data['BATCH_VALUE_LEDGER'].nativeFeeConsumed,
                '0.01000000', JSON.stringify(row));
            assert.strictEqual(batched.leg.ctx.paidGasCeiling, row.expected, JSON.stringify(row));
            assert.strictEqual(batched.leg.ctx.gasCost, 1000, JSON.stringify(row));
            assert.strictEqual(String(batched.leg.ctx.fee), '0.01', JSON.stringify(row));
        }
    });
});
