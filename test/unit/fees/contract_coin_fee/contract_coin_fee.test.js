'use strict';

// Copyright (c) 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

const assert = require('assert');
const { makeUtil, makeDb, makeCtx, FEE_DEST } = require('../fee_quote.test/helpers/quote_ctx.js');
const fees = require('../../../../src/actions/execute/fees.js');
const settle = require('../../../../src/actions/execute/settle.js');
const deployFees = require('../../../../src/actions/deploy/fees.js');
const issueFees = require('../../../../src/actions/issue/fees.js');
const { priceCarrier } = require('../../../../src/actions/deploy/deploy_chunk/fees.js');
const Batch = require('../../../../src/actions/batch/index.js');
const { nameDeniedFee } = require('../../../../src/actions/actions_class/preflight_fee_lane.js');
const { registry, UNARMED } = require('../../../../src/consensus/gate_registry.js');
const coinFee = require('../../../../src/consensus/contract_coin_fee.js');
const { setXchainFeeHeight } = require('../../../helpers/xchain_fee_height.js');

const START = 100;
const LIMITS = { GAS_CEILING: 250000 };
const outputs = value => value == null ? [] : [{ address: FEE_DEST, value }];

function handler(coin = 'LTC', tokenInfo = null){
    const util = makeUtil(coin, FEE_DEST);
    util.config.NETWORK = 'regtest';
    const db = makeDb({ gasToken: tokenInfo, prices: { 'XCHAIN/USD': '1', [coin + '/USD']: '1' } });
    const records = { fees: [], executions: [], debits: [] };
    Object.assign(db, {
        getAddressBalances: async () => ({ 1: '100' }),
        createContractExecution: async row => records.executions.push(row),
        createFeeRecord: async row => records.fees.push(row),
        updateBalances: async () => {}, updateTokens: async () => {},
    });
    util.processTransactionLedgerChanges = async (database, data, credits, debits) => records.debits.push(...debits);
    util.addAddressTicker = () => {};
    util.getTickersList = () => [];
    util.getAddressesList = () => ({});
    return { util, config: util.config, indexerDb: db, decoderDb: {}, records,
        mapper: { createMappings: async () => {} } };
}

function context(height = START, paid = '0.01', extra = {}){
    return {
        data: { SOURCE: 'caller', BLOCK_INDEX: height, BLOCK_TIME: 1000, ACTION_INDEX: 5,
            METHOD: 'run', METHOD_PARAMS: '', TX_OUTPUTS: outputs(paid), ...extra },
        error: null, paidGasCeiling: null, gasUsed: 1000, execCeiling: 1000,
        nestedGasUnused: 0, emittedCount: 0, vmError: null,
    };
}

function deployment(data){
    return { data, code: 'export const value = 1;', error: null, heldVerdict: null,
        skipBaseFee: false, paidFeePaymentMode: null, pendingDebits: [],
        gasLimit: 5000, hardenChunkGroup: false, isChunked: false };
}

function heightHooks(){
    let restore;
    beforeEach(() => {
        const prior = registry.getReadOverlay();
        registry.setReadOverlay((key, value) => key === coinFee.GATE
            ? { mainnet: UNARMED, testnet: UNARMED, regtest: START }
            : key === 'execute_native_metered_gas_activation.EXECUTE_NATIVE_METERED_GAS_ACTIVATION'
                ? { mainnet: UNARMED, testnet: UNARMED, regtest: 0 }
            : (prior ? prior(key, value) : value));
        const restoreXchain = setXchainFeeHeight(START);
        restore = () => { restoreXchain(); registry.setReadOverlay(prior || ((key, value) => value)); };
    });
    afterEach(() => restore());
}

describe('Contract coin fee without XCHAIN @regression @tier1', function () {
    heightHooks();

    it('refuses an absent oracle instead of accepting an unpriced coin payment', async function () {
        const h = handler(), ctx = context();
        h.indexerDb.getLatestPrice = async () => null;
        await fees.chargeGasFee.call(h, ctx, LIMITS);
        assert.match(ctx.error, /oracle price|price.*XCHAIN/i);
    });

    it('applies the coin fee from the height and refuses missing or underpaid outputs', async function () {
        for(const coin of ['LTC', 'DOGE', 'BTC']){
            for(const [height, paid, refused] of [[START - 1, null, false], [START, null, true],
                [START, '0.00949999', true], [START, '0.00950000', false]]){
                const h = handler(coin), ctx = context(height, paid);
                await fees.chargeGasFee.call(h, ctx, LIMITS);
                assert.strictEqual(!!ctx.error, refused, coin + ':' + height + ':' + paid);
                if(!refused && height === START) assert.strictEqual(ctx.feePaymentMode, 1);
            }
        }
    });

    it('validates coin payment even before the all-chains XCHAIN fee height', async function () {
        const restore = setXchainFeeHeight(START + 10);
        try {
            for(const coin of ['BTC', 'LTC']){
                const h = handler(coin), ctx = context(START, null);
                await fees.chargeGasFee.call(h, ctx, LIMITS);
                assert.strictEqual(ctx.error, 'invalid: insufficient fee (native coin output required)');
            }
        } finally { restore(); }
    });

});

describe('Contract coin fee settlement without XCHAIN @regression @tier1', function () {
    heightHooks();

    it('books native execution history without a token debit and preserves the paid gas budget', async function () {
        for(const coin of ['LTC', 'DOGE']){
            const h = handler(coin), ctx = context(START, '0.019');
            await fees.chargeGasFee.call(h, ctx, LIMITS);
            assert.strictEqual(ctx.paidGasCeiling, 2000);
            ctx.execCeiling = 2000;
            ctx.gasUsed = 1500;
            await settle.settleExecution.call(h, ctx);
            assert.strictEqual(h.records.fees.length, 1);
            assert.strictEqual(h.records.fees[0].PAYMENT_MODE, 1);
            assert.strictEqual(String(h.records.fees[0].AMOUNT), '0.015');
            assert.strictEqual(h.records.fees[0].NATIVE_COIN_AMOUNT, '0.01900000');
            assert.strictEqual(h.records.executions[0].FEE_PAYMENT_MODE, 1);
            assert.deepStrictEqual(h.records.debits, []);
            ctx.vmError = 'out_of_gas';
            ctx.gasUsed = 2001;
            await settle.settleExecution.call(h, ctx);
            assert.strictEqual(ctx.gasBilled, 2000);
            assert.strictEqual(ctx.data.NATIVE_COIN_AMOUNT, '0.01900000');
        }
    });

    it('keeps emitted issuance exemptions and refuses unfunded economic issuance on both chains', async function () {
        for(const coin of ['LTC', 'DOGE']){
            for(const exempt of [true, false]){
                const h = handler(coin);
                h.actions = { protocolChanges: { isEnabled: async name =>
                    name === 'ISSUANCE_FEE_EMISSION_EXEMPT' ? exempt : true } };
                const ctx = { data: { ...context().data, TICK: 'NEW', IS_EMISSION: true },
                    tokenInfo: null, parentInfo: null, fees: { TICK_ID: 1, AMOUNT: '0' },
                    balances: {}, error: null };
                await issueFees.priceIssuance.call(h, ctx);
                await issueFees.validateFeePayment.call(h, ctx);
                assert.strictEqual(ctx.error, exempt ? null : 'invalid: insufficient funds (FEE)');
            }
        }
    });

    it('keeps system-injected calls exempt and refuses a contract-made upload without coin', async function () {
        const h = handler(), ctx = context(START, null, { IS_EMISSION: true });
        await fees.chargeGasFee.call(h, ctx, LIMITS);
        await settle.settleExecution.call(h, ctx);
        assert.strictEqual(ctx.error, null);
        assert.deepStrictEqual(h.records.fees, []);
        const run = deployment(ctx.data);
        await deployFees.priceDeployment(h, run);
        await deployFees.validateFeePayment(h, run);
        assert.strictEqual(run.error, 'invalid: insufficient fee (native coin output required)');
    });

});

describe('Contract coin fee token arrival and activation @regression @tier1', function () {
    heightHooks();

    it('immediately uses the existing XCHAIN lane when the token arrives', async function () {
        const h = handler('LTC', { TICK_ID: 1 }), ctx = context(START, null);
        await fees.chargeGasFee.call(h, ctx, LIMITS);
        assert.strictEqual(ctx.error, null);
        assert.strictEqual(ctx.feePaymentMode, 2);
        assert.strictEqual(String(ctx.balances[1]), '99.99');
    });

    it('keeps public networks unarmed', async function () {
        for(const network of ['mainnet', 'testnet']){
            const h = handler(); h.config.NETWORK = network;
            const ctx = context(10000000, null);
            await fees.chargeGasFee.call(h, ctx, LIMITS);
            assert.strictEqual(ctx.error, null);
            await settle.settleExecution.call(h, ctx);
            assert.deepStrictEqual(h.records.fees, []);
        }
    });
});

describe('Contract upload coin fee parity @regression @tier1', function () {
    heightHooks();

    it('charges inline uploads and each carried part using the same coin bands as Dogecoin', async function () {
        for(const coin of ['LTC', 'DOGE']){
            for(const paid of [null, '0.00000001', '100']){
                const h = handler(coin), data = context(START, paid).data;
                const run = deployment(data);
                await deployFees.priceDeployment(h, run);
                await deployFees.validateFeePayment(h, run);
                assert.strictEqual(!!run.error, paid !== '100', coin + ':inline:' + paid);
                const part = await priceCarrier(h, { ...data, CODE_PART: 'abcd' }, null);
                assert.strictEqual(!!part.error, paid !== '100', coin + ':part:' + paid);
                if(paid === '100'){
                    assert.strictEqual(run.feePaymentMode, 1);
                    assert.strictEqual(part.feePaymentMode, 1);
                }
            }
        }
    });

    it('keeps the earlier rule for an upload and a part before the height', async function () {
        const h = handler(), data = context(START - 1, null).data;
        const run = deployment(data);
        await deployFees.priceDeployment(h, run);
        await deployFees.validateFeePayment(h, run);
        assert.strictEqual(run.error, null);
        assert.strictEqual((await priceCarrier(h, { ...data, CODE_PART: 'abcd' }, null)).error, null);
    });

    it('refuses a deferred native constructor just as on a chain holding XCHAIN', async function () {
        for(const token of [null, { TICK_ID: 1 }]){
            const h = handler('LTC', token), run = deployment(context().data);
            run.feePaymentMode = 1;
            run.pendingCodeHash = 'pending';
            run.constructorParams = '[]';
            await deployFees.refuseDeferredNativeConstructor(h, run);
            assert.match(run.error, /native-paid constructor needs every chunk first/);
        }
    });
});

async function batchCalls(paid){
    const h = handler();
    let next = 10;
    Object.assign(h.indexerDb, { createBatch: async () => {}, isActionAllowed: async () => true,
        createActionIndex: async () => next++ });
    const legs = [];
    const actions = { ...h, protocolChanges: { isEnabled: async () => true },
        isBatchProbeForbiddenSubAction: () => false,
        processAction: async (action, params, data) => {
            const ctx = context(); ctx.data = data;
            await fees.chargeGasFee.call(h, ctx, LIMITS);
            data.STATUS = ctx.error || 'valid'; legs.push(ctx);
        } };
    const data = { ...context(START, paid).data, ACTION: 'BATCH', FORMAT: 0,
        TX_DATA: 'BATCH|0|EXECUTE|0|7|run;EXECUTE|0|7|run' };
    await new Batch(actions).parse(['0'], data, null);
    return { data, legs };
}

describe('Contract call BATCH coin fee @regression @tier1', function () {
    heightHooks();

    it('allocates one base share per call and refuses a second unpaid call', async function () {
        const enough = await batchCalls('0.02');
        assert.strictEqual(enough.data.STATUS, 'valid');
        assert.strictEqual(enough.legs.length, 2);
        for(const ctx of enough.legs){
            assert.strictEqual(ctx.error, null);
            assert.strictEqual(ctx.feePaymentMode, 1);
            assert.strictEqual(ctx.data.NATIVE_COIN_AMOUNT, '0.01000000');
            assert.strictEqual(ctx.paidGasCeiling, 1052);
        }
        assert.strictEqual(enough.legs[0].data.BATCH_VALUE_LEDGER.nativeFeeConsumed, '0.02000000');
        const short = await batchCalls('0.01');
        assert.strictEqual(short.legs[0].error, null);
        assert.match(short.legs[1].error, /fee output has zero value/);
    });
});

describe('Contract coin fee quote and preflight @regression @tier1', function () {
    heightHooks();

    it('quotes a positive native upload fee without a token throughout the notice window', async function () {
        const h = handler(), { ctx } = makeCtx(h.util, h.indexerDb);
        const params = ['4', 'hash', '0', '1', 'abcd'];
        const below = await ctx.staticProtocolFee('DEPLOY', params, START - 1, 'caller', 'native');
        const after = await ctx.staticProtocolFee('DEPLOY', params, START, 'caller', 'native');
        assert.ok(h.util.bcgt(below.xchainFee, 0));
        assert.ok(h.util.bcgt(after.xchainFee, 0));
        const paid = await ctx.priceFeeQuote({ blockIndex: START, blockTime: 1000 }, after.xchainFee);
        const data = { ...context(START, paid.requiredFeeNative).data, CODE_PART: 'abcd' };
        const booked = await priceCarrier(h, data, null);
        assert.strictEqual(booked.error, null);
        assert.strictEqual(data.NATIVE_COIN_AMOUNT, paid.requiredFeeNative);
    });

    it('quotes the same sequential BATCH shares that booking accepts', async function () {
        const h = handler(), { ctx } = makeCtx(h.util, h.indexerDb, { dryRun: {
            xchainFee: null,
            batchFees: [{ action: 'EXECUTE', xchainFee: '0.01' }, { action: 'EXECUTE', xchainFee: '0.01' }],
            subCommands: [{ action: 'EXECUTE', status: 'valid' }, { action: 'EXECUTE', status: 'valid' }],
        } });
        const quote = await ctx.computeFeeQuote({ action: 'BATCH',
            params: ['0', 'EXECUTE', '0', '7', 'run;EXECUTE', '0', '7', 'run'], source: 'caller' }, true);
        assert.strictEqual(quote.requiredFeeNative, '0.02000000');
        const booked = await batchCalls(quote.requiredFeeNative);
        assert.ok(booked.legs.every(leg => leg.error === null));
    });

    it('quotes metered calls with the existing safety margin instead of zero', async function () {
        const h = handler(), { ctx } = makeCtx(h.util, h.indexerDb, { dryRun: { xchainFee: '0.02' } });
        const quote = await ctx.computeFeeQuote({ action: 'EXECUTE', params: ['0', '7', 'run'], source: 'caller' }, true);
        assert.strictEqual(quote.requiredFeeNative, '0.02400000');
        const execution = context(START, quote.requiredFeeNative);
        await fees.chargeGasFee.call(h, execution, LIMITS);
        assert.ok(execution.paidGasCeiling >= 2000);
    });

    it('names native mode and fee before signing, including the notice window', async function () {
        for(const block of [START - 24, START]){
            const h = handler(); h.indexerDb.getLatestBlockIndex = async () => block;
            const { ctx } = makeCtx(h.util, h.indexerDb);
            const request = { action: 'DEPLOY', params: ['4', 'hash', '0', '1', 'abcd'], source: 'caller' };
            const answer = await nameDeniedFee(ctx, { supported: false, valid: false, denied: true }, request);
            assert.strictEqual(answer.valid, false);
            assert.strictEqual(answer.denied, undefined);
            assert.strictEqual(answer.feeModeNeeded, true);
            assert.strictEqual(answer.feeMode, 'native');
            assert.ok(h.util.bcgt(answer.requiredFeeNative, 0));
            assert.match(answer.error, /LTC.*XCHAIN is absent/);
        }
    });
});

describe('Contract coin fee bundled network heights @regression @tier1', function () {
    it('charges regtest at zero and preserves public-network admission', async function () {
        for(const coin of ['BTC', 'LTC', 'DOGE']){
            for(const network of ['regtest', 'mainnet', 'testnet']){
                const h = handler(coin); h.config.NETWORK = network;
                const start = coinFee.startHeight(h.config);
                const heights = network === 'regtest' ? [0] : start === null ? [100000000] : [start - 1, start];
                for(const height of heights){
                    const ctx = context(height, null);
                    await fees.chargeGasFee.call(h, ctx, LIMITS);
                    assert.strictEqual(!!ctx.error, start !== null && height >= start, coin + ':' + network);
                }
            }
        }
    });
});
