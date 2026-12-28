// Copyright (c) 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const crypto = require('crypto');
const sinon = require('sinon');
const Actions = require('../../../src/actions/index.js');
const Deploy = require('../../../src/actions/deploy/index.js');
const registry = require('../../../src/consensus/gate_registry.js');
const { sourceGas, sourceTokens } = require('xchain-vm/src/metering/source_price.js');
const {
    baseManifest, deployData, freshDeploySuite,
} = require('../actions/contract/deploy.test/helpers/deploy_suite.js');

const GATE = 'vm_allocation_meter_activation.VM_ALLOCATION_METER_ACTIVATION';
const CODE = 'module.exports={run:function(){return 1}};';
const CODE_B64 = Buffer.from(CODE, 'utf8').toString('base64');
const CODE_HASH = crypto.createHash('sha256').update(CODE).digest('hex');
const SOURCE = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH';
const FEE_DESTINATION = 'feeDestinationAddr111111111111111';
const PRICES = {
    'XCHAIN/USD': '1.00000000',
    'BTC/USD': '50000.00000000',
    'LTC/USD': '100.00000000',
    'DOGE/USD': '0.10000000',
};

function carrierRow(){
    return { chunk_index: 0, total_chunks: 1, code_part: CODE_B64, action_index: 10 };
}

function chunkFixture(codeBytes, totalChunks, tokenTarget){
    const executable = 'module.exports={run:function(){return 1}};';
    const tokenPadding = tokenTarget
        ? ';'.repeat(tokenTarget - sourceTokens(executable)) : '';
    const prefix = executable + tokenPadding + '/*';
    const suffix = '*/';
    const code = prefix + 'x'.repeat(codeBytes - Buffer.byteLength(prefix) - Buffer.byteLength(suffix)) + suffix;
    const encoded = Buffer.from(code, 'utf8').toString('base64');
    const width = Math.ceil(encoded.length / totalChunks);
    const rows = [];
    for(let i = 0; i < totalChunks; i++){
        rows.push({
            chunk_index: i,
            total_chunks: totalChunks,
            code_part: encoded.slice(i * width, (i + 1) * width),
            action_index: 10 + i,
        });
    }
    return {
        code,
        rows,
        hash: crypto.createHash('sha256').update(code).digest('hex'),
    };
}

function successfulLoad(gasUsed = 1000){
    return {
        success: true, gasUsed, returnValue: '{}',
        stateChanges: [], stateDeletes: [], emittedActions: [],
    };
}

function quoteContext(indexer, loadResult = successfulLoad()){
    const dryRunVm = { execute: sinon.stub().resolves(loadResult) };
    return {
        config: indexer.config,
        util: indexer.util,
        indexerDb: indexer.indexerDb,
        vm: indexer.vm,
        dryRunVm,
        actionAliases: {},
        protocolChanges: { isEnabled: async (name) => name === 'DEPLOY_BASE64_CODE' },
        nativeFeeMandatory: Actions.prototype.nativeFeeMandatory,
        gasTokenPresent: Actions.prototype.gasTokenPresent,
        decodeDeployCodeBytes: Actions.prototype.decodeDeployCodeBytes,
        staticProtocolFee: Actions.prototype.staticProtocolFee,
        staticFeeQuote: Actions.prototype.staticFeeQuote,
        batchProbeForbiddenSubAction: Actions.prototype.batchProbeForbiddenSubAction,
        priceFeeQuote: Actions.prototype.priceFeeQuote,
        computeFeeQuote: Actions.prototype.computeFeeQuote,
    };
}

function configureSuite(coin, network, tipHeight, balance){
    const suite = freshDeploySuite();
    const { indexer, actionsCtx } = suite;
    const db = indexer.indexerDb;
    indexer.config.COIN = coin;
    indexer.config.CHAIN = coin;
    indexer.config.NETWORK = network;
    indexer.config.GAS_PRICE = '0.00001';
    indexer.config.FEE_TOLERANCE_MIN = '0.95';
    indexer.config.FEE_TOLERANCE_MAX = '1.10';
    indexer.config.ORACLE_MAX_PRICE_AGE_SECONDS = 1800;
    indexer.config.ADDRESS = Object.assign({}, indexer.config.ADDRESS, {
        FEE_DESTINATION,
    });
    indexer.util.config = indexer.config;
    indexer.vm = actionsCtx.vm;
    db.apiView = () => db;
    db.getLatestBlockIndex = sinon.stub().resolves(tipHeight);
    db.getBlockTime = sinon.stub().resolves(1900000000);
    db.getLatestPrice = sinon.stub().callsFake(async (pair) => ({
        price: PRICES[pair], roundNumber: 7, block_timestamp: 1900000000,
    }));
    db.getAddressId.resolves(null);
    db.getAddressBalances.resolves({ 1: balance == null ? '1000000' : balance });
    db.getDeployChunksForAssembly = sinon.stub().resolves([carrierRow()]);
    return suite;
}


async function quoteAndSettleAssembled(fixture, paymentMode, options = {}){
    const coin = 'BTC';
    const network = 'mainnet';
    const start = registry.get(GATE)[coin + ':' + network];
    const blockHeight = options.blockHeight == null ? start + 1 : options.blockHeight;
    const sourcePriceActive = registry.activeAt(GATE, network, coin, blockHeight, null);
    const { indexer, actionsCtx } = configureSuite(coin, network, blockHeight - 1);
    const db = indexer.indexerDb;
    db.getDeployChunksForAssembly.resolves(fixture.rows);
    actionsCtx.vm.readManifest.resolves({
        success: true,
        manifest: baseManifest(options.constructor === true),
        error: null,
        ...(sourcePriceActive ? { sourceGas: sourceGas(fixture.code) } : {}),
    });
    if(options.constructor === true)
        actionsCtx.vm.execute.resolves(successfulLoad(
            sourcePriceActive ? sourceGas(fixture.code) : 0));
    indexer.util.detectFeePaymentMode = () => paymentMode;
    const params = ['2', fixture.hash, '100000', options.constructor === true ? 'init' : ''];
    const quote = await quoteContext(indexer).computeFeeQuote({
        action: 'DEPLOY', params, source: SOURCE,
    });
    const quoteAssemblyReads = db.getDeployChunksForAssembly.callCount;
    if(options.xchainPriceMultiplier){
        db.getLatestPrice.callsFake(async (pair) => ({
            price: pair === 'XCHAIN/USD'
                ? indexer.util.bcmul(PRICES[pair], options.xchainPriceMultiplier, 8)
                : PRICES[pair],
            roundNumber: 8,
            block_timestamp: 1900000000,
        }));
    }
    let nativePayment = quote.requiredFeeNative;
    if(options.constructor === true && quote.constructorLimitRequiredFeeNative !== undefined)
        nativePayment = quote.constructorLimitRequiredFeeNative;
    if(options.nativePayment)
        nativePayment = options.nativePayment(quote, indexer.util);
    if(options.blockLimit){
        actionsCtx.config.CONTRACT_WORK_CAP = 1;
        db._contractWorkUnits = 1;
    }
    const debits = [];
    const processLedger = indexer.util.processTransactionLedgerChanges.bind(indexer.util);
    indexer.util.processTransactionLedgerChanges = async (ledgerDb, data, credits, rows, escrows) => {
        for(const row of rows) debits.push(row.slice());
        return processLedger(ledgerDb, data, credits, rows, escrows);
    };
    const data = deployData({
        FORMAT: 2,
        SOURCE,
        BLOCK_INDEX: blockHeight,
        BLOCK_TIME: 1900000000,
        ACTION_INDEX: 100,
        TX_OUTPUTS: paymentMode === 'native'
            ? [{ address: FEE_DESTINATION, value: nativePayment }]
            : [],
    });
    await new Deploy(actionsCtx).parse(params, data, null);
    const booked = debits.filter(row => row[0] === indexer.config.GAS && row[2] === SOURCE)
        .reduce((sum, row) => indexer.util.bcadd(sum, row[1], 8), '0');
    return {
        quote,
        util: indexer.util,
        quoteAssemblyReads,
        sourcePriceActive,
        status: data.STATUS,
        booked: indexer.util.bcformat(booked, 8),
        nativePayment,
        nativeCoinAmount: data.NATIVE_COIN_AMOUNT,
        constructorGasCeiling: actionsCtx.vm.execute.lastCall
            ? actionsCtx.vm.execute.lastCall.args[0].gasCeiling : null,
    };
}

function paramsFor(chunked, constructorParams = ''){
    return chunked
        ? ['2', CODE_HASH, '100000', constructorParams]
        : ['0', CODE_B64, '100000', constructorParams];
}

async function quoteAt({ coin, network, blockHeight, chunked, paymentMode, constructorParams,
                         loadResult }){
    const { indexer } = configureSuite(coin, network, blockHeight - 1);
    const quote = quoteContext(indexer, loadResult);
    const params = paramsFor(chunked, constructorParams);
    if(paymentMode === 'native')
        return quote.computeFeeQuote({ action: 'DEPLOY', params, source: SOURCE });
    return quote.staticProtocolFee(
        'DEPLOY', params, blockHeight, SOURCE, 'xchain');
}

async function runAt({ coin, network, blockHeight, chunked, paymentMode, payment, loadResult }){
    const balance = paymentMode === 'xchain' ? payment : '1000000';
    const { indexer, actionsCtx } = configureSuite(
        coin, network, blockHeight - 1, balance);
    const db = indexer.indexerDb;
    const active = registry.activeAt(GATE, network, coin, blockHeight, null);
    actionsCtx.vm.readManifest.resolves({
        success: true,
        manifest: baseManifest(false),
        error: null,
        ...(active ? { sourceGas: sourceGas(CODE) } : {}),
    });
    if(loadResult) actionsCtx.vm.execute.resolves(loadResult);
    indexer.util.detectFeePaymentMode = () => paymentMode;

    const data = deployData({
        FORMAT: chunked ? 2 : 0,
        SOURCE,
        BLOCK_INDEX: blockHeight,
        BLOCK_TIME: 1900000000,
        TX_OUTPUTS: paymentMode === 'native'
            ? [{ address: FEE_DESTINATION, value: payment }]
            : [],
    });
    await new Deploy(actionsCtx).parse(paramsFor(chunked), data, null);
    const execution = db.createContractExecution.lastCall;
    return {
        active,
        status: data.STATUS,
        chargedGas: execution ? Number(execution.args[0].GAS_USED) : null,
        manifestReads: actionsCtx.vm.readManifest.callCount,
    };
}

describe('DEPLOY source price quote and block parity @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('quotes the source payment that the native validator checks after activation', async function () {
        const coin = 'BTC';
        const network = 'mainnet';
        const blockHeight = registry.get(GATE)[coin + ':' + network] + 1;
        const quote = await quoteAt({ coin, network, blockHeight, chunked: false, paymentMode: 'native' });
        const run = await runAt({
            coin, network, blockHeight, chunked: false, paymentMode: 'native',
            payment: quote.requiredFeeNative,
        });
        assert.strictEqual(run.status, 'valid');
        assert.strictEqual(quote.sourceGas, sourceGas(CODE));
        assert.strictEqual(run.chargedGas, quote.gasCost);
    });

    it('quotes ledger payment for one, two and four parts across activation, payer and constructor', async function () {
        const start = registry.get(GATE)['BTC:mainnet'];
        const phases = [
            { name: 'before', blockHeight: start - 12 },
            { name: 'lookahead', blockHeight: start - 11, lookahead: true },
            { name: 'after', blockHeight: start + 1 },
        ];
        const legacyNote = 'DEPLOY is priced from the gas schedule without running a contract method: ' +
            'the fee is the protocol fee the chain checks the native-coin output against, but ' +
            'on-chain validity is NOT pre-judged. DEPLOY only checks that the module loads within ' +
            'the call budget, using the isolated dry-run VM.';
        for(const [parts, bytes, tokens] of [[1, 3000], [2, 8000], [4, 21605, 7744]]){
            const fixture = chunkFixture(bytes, parts, tokens);
            for(const phase of phases){
                for(const constructor of [false, true]){
                    for(const paymentMode of ['xchain', 'native']){
                        const result = await quoteAndSettleAssembled(fixture, paymentMode, {
                            blockHeight: phase.blockHeight,
                            constructor,
                        });
                        const label = [parts, phase.name,
                            constructor ? 'constructor' : 'plain', paymentMode].join(':');
                        assert.strictEqual(result.status, 'valid', label + ':status');
                        assert.strictEqual(result.quoteAssemblyReads, 1, label + ':quote reads');
                        if(paymentMode === 'xchain'){
                            const sourceFee = result.util.bcmul(
                                sourceGas(fixture.code), '0.00001', 8);
                            const expectedBooked = phase.lookahead
                                ? result.util.bcsub(result.quote.xchainFee, sourceFee, 8)
                                : result.quote.xchainFee;
                            assert.strictEqual(result.booked,
                                result.util.bcformat(expectedBooked, 8), label + ':booked');
                        } else {
                            assert.strictEqual(result.booked, '0.00000000', label + ':booked');
                            assert.strictEqual(result.nativeCoinAmount,
                                result.nativePayment, label + ':native payment');
                        }
                        if(phase.name === 'before' && paymentMode === 'native'){
                            assert.strictEqual(result.quote.gasCost, 100000, label + ':legacy gas');
                            assert.strictEqual(result.quote.sourceGas, 0, label + ':legacy source');
                            assert.strictEqual(result.quote.requiredFeeNative,
                                '0.00002000', label + ':legacy required');
                            assert.strictEqual(result.quote.expectedNative,
                                '0.00002000', label + ':legacy expected');
                            assert.strictEqual(result.quote.minAcceptable,
                                '0.00001900', label + ':legacy minimum');
                            assert.strictEqual(result.quote.maxAcceptable,
                                '0.00002200', label + ':legacy maximum');
                            assert.strictEqual(result.quote.valid, null, label + ':legacy valid');
                            assert.strictEqual(result.quote.error, null, label + ':legacy error');
                            assert.strictEqual(result.quote.note, legacyNote, label + ':legacy note');
                        }
                        if(parts === 1 && phase.lookahead && paymentMode === 'xchain'){
                            assert.strictEqual(result.util.bcformat(result.util.bcsub(
                                result.quote.xchainFee, result.booked, 8), 8),
                            '0.00001000', label + ':intentional lookahead');
                        }
                        sinon.restore();
                    }
                }
            }
        }
    });

    it('assembles a maximum-size quote with one bounded group read', async function () {
        const fixture = chunkFixture(Deploy.MAX_CODE_SIZE, 12);
        const start = registry.get(GATE)['BTC:mainnet'];
        const result = await quoteAndSettleAssembled(fixture, 'native', {
            blockHeight: start - 12,
        });
        assert.strictEqual(result.status, 'valid');
        assert.strictEqual(result.quoteAssemblyReads, 1);
        assert.strictEqual(result.quote.gasCost, 100000);
        assert.strictEqual(result.quote.xchainGasCost, 755360);
        assert.strictEqual(result.quote.xchainFee, '7.55360000');
    });

    it('keeps the pre-source native verdict while settlement still rejects an oversize publish', async function () {
        const fixture = chunkFixture(Deploy.MAX_CODE_SIZE + 1, 12);
        const start = registry.get(GATE)['BTC:mainnet'];
        const blockHeight = start - 12;
        const configured = configureSuite('BTC', 'mainnet', blockHeight - 1);
        configured.indexer.indexerDb.getDeployChunksForAssembly.resolves(fixture.rows);
        const quote = quoteContext(configured.indexer);
        const answer = await quote.computeFeeQuote({
            action: 'DEPLOY', params: ['2', fixture.hash, '100000', ''], source: SOURCE,
        });
        assert.strictEqual(answer.valid, null);
        assert.strictEqual(answer.error, null);
        assert.strictEqual(answer.requiredFeeNative, '0.00002000');
        assert.strictEqual(quote.dryRunVm.execute.callCount, 0,
            'the pre-source native quote keeps its staged no-load verdict');

        configured.indexer.util.detectFeePaymentMode = () => 'native';
        const data = deployData({
            FORMAT: 2, SOURCE, BLOCK_INDEX: blockHeight, BLOCK_TIME: 1900000000,
            TX_OUTPUTS: [{ address: FEE_DESTINATION, value: answer.requiredFeeNative }],
        });
        await new Deploy(configured.actionsCtx).parse(
            ['2', fixture.hash, '100000', ''], data, null);
        assert.strictEqual(data.STATUS, 'invalid: CODE_ENCODING (exceeds max size)');
    });

    it('cancels a quote waiting on assembled parts before it can start the VM', async function () {
        const fixture = chunkFixture(3000, 1);
        const start = registry.get(GATE)['BTC:mainnet'];
        const configured = configureSuite('BTC', 'mainnet', start - 12);
        let releaseAssembly;
        const delayedAssembly = new Promise((resolve) => { releaseAssembly = resolve; });
        configured.indexer.indexerDb.getDeployChunksForAssembly.returns(delayedAssembly);
        const quote = quoteContext(configured.indexer);
        quote.util.withTimeout = sinon.stub().callsFake(async (promise) => {
            promise.catch(() => {});
            throw new Error('Watchdog timeout: feequote DEPLOY load probe exceeded 2500ms');
        });

        const answer = await quote.computeFeeQuote({
            action: 'DEPLOY', params: ['2', fixture.hash, '100000', ''], source: SOURCE,
        });
        assert.strictEqual(answer.busy, true);
        assert.strictEqual(answer.retryable, true);
        releaseAssembly(fixture.rows);
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
        assert.strictEqual(quote.dryRunVm.execute.callCount, 0);
        assert.strictEqual(configured.indexer.indexerDb.getDeployChunksForAssembly.callCount, 1);
        assert.strictEqual(quote._contractLoadQuoteCache, undefined);
    });

    it('uses the chosen-limit coin amount for a final assembled constructor', async function () {
        const fixture = chunkFixture(8000, 2);
        const exact = await quoteAndSettleAssembled(fixture, 'native', { constructor: true });
        assert.strictEqual(exact.status, 'valid');
        assert.strictEqual(exact.nativePayment, exact.quote.constructorLimitRequiredFeeNative);
        assert.strictEqual(exact.constructorGasCeiling, sourceGas(fixture.code) + 100000);

        const over = await quoteAndSettleAssembled(fixture, 'native', {
            constructor: true,
            nativePayment: (quote, util) => util.bcformat(util.bcmul(
                quote.constructorLimitRequiredFeeNative, 2, 8), 8),
        });
        assert.strictEqual(over.status, 'valid');
        assert.strictEqual(over.nativeCoinAmount, over.nativePayment);
        assert.strictEqual(over.constructorGasCeiling, sourceGas(fixture.code) + 100000);
    });

    it('revalues a final assembled constructor payment at the settlement price', async function () {
        const fixture = chunkFixture(8000, 2);
        const moved = await quoteAndSettleAssembled(fixture, 'native', {
            constructor: true,
            xchainPriceMultiplier: 2,
        });
        assert.strictEqual(moved.status, 'valid');
        assert.ok(moved.constructorGasCeiling > sourceGas(fixture.code));
        assert.ok(moved.constructorGasCeiling < sourceGas(fixture.code) + 100000);
    });

    it('books each fee mode consistently when a final constructor reaches the block limit', async function () {
        const fixture = chunkFixture(8000, 2);
        for(const paymentMode of ['xchain', 'native']){
            const result = await quoteAndSettleAssembled(fixture, paymentMode, {
                constructor: true,
                blockLimit: true,
            });
            assert.strictEqual(result.status, 'invalid: BLOCK_LIMIT', paymentMode + ':status');
            assert.strictEqual(result.booked, '0.00000000', paymentMode + ':gas debit');
            if(paymentMode === 'native')
                assert.strictEqual(result.nativeCoinAmount, result.nativePayment);
        }
    });

    it('prices the source rule for the next block instead of the committed tip', async function () {
        const coin = 'BTC';
        const network = 'mainnet';
        const blockHeight = registry.get(GATE)[coin + ':' + network];
        const quote = await quoteAt({ coin, network, blockHeight, chunked: false, paymentMode: 'native' });
        assert.strictEqual(quote.blockIndex, blockHeight - 1);
        assert.strictEqual(quote.sourceGas, sourceGas(CODE));
        const run = await runAt({
            coin, network, blockHeight, chunked: false, paymentMode: 'native',
            payment: quote.requiredFeeNative,
        });
        assert.strictEqual(run.status, 'valid');
        assert.strictEqual(run.chargedGas, quote.gasCost);
    });

    it('accepts exact quotes and rejects one unit below minimum across every public boundary', async function () {
        this.timeout(120000);
        for(const coin of ['BTC', 'LTC', 'DOGE']){
            for(const network of ['mainnet', 'testnet']){
                const start = registry.get(GATE)[coin + ':' + network];
                for(const blockHeight of [start - 1, start, start + 1]){
                    for(const chunked of [false, true]){
                        for(const paymentMode of ['xchain', 'native']){
                            const label = [coin, network, blockHeight,
                                chunked ? 'assembled' : 'inline', paymentMode].join(':');
                            try {
                                const quote = await quoteAt({
                                    coin, network, blockHeight, chunked, paymentMode,
                                });
                                const exactPayment = paymentMode === 'native'
                                    ? quote.requiredFeeNative : quote.xchainFee;
                                const minimum = paymentMode === 'native'
                                    ? quote.minAcceptable : quote.xchainFee;
                                const util = configureSuite(
                                    coin, network, blockHeight - 1).indexer.util;
                                const below = String(util.bcsub(minimum, '0.00000001', 8));
                                const exact = await runAt({
                                    coin, network, blockHeight, chunked, paymentMode,
                                    payment: exactPayment,
                                });
                                assert.strictEqual(exact.status, 'valid', label + ':exact');
                                const lookaheadSource = paymentMode === 'native' &&
                                    blockHeight >= start - 11;
                                assert.strictEqual(exact.chargedGas,
                                    exact.active ? quote.gasCost : quote.gasCost - (lookaheadSource ? sourceGas(CODE) : 0),
                                    label + ':charge');
                                assert.strictEqual(quote.sourceGas || 0,
                                    (exact.active || lookaheadSource) ? sourceGas(CODE) : 0, label + ':source');

                                const short = await runAt({
                                    coin, network, blockHeight, chunked, paymentMode,
                                    payment: below,
                                });
                                if(lookaheadSource && !exact.active){
                                    if(short.status === 'valid')
                                        assert.strictEqual(short.manifestReads, 1, label + ':legacy work');
                                    else {
                                        assert.match(short.status, /^invalid: /, label + ':rounded below');
                                        assert.strictEqual(short.manifestReads, 0, label + ':rounded refusal');
                                    }
                                } else {
                                    assert.match(short.status, /^invalid: /, label + ':below');
                                    assert.strictEqual(short.manifestReads, 0,
                                        label + ':unpaid source work');
                                }
                            } finally {
                                sinon.restore();
                            }
                        }
                    }
                }
            }
        }
    });

    it('raises only coin quotes beginning twelve tip blocks before activation', async function () {
        for(const coin of ['BTC', 'LTC', 'DOGE']){
            const start = registry.get(GATE)[coin + ':mainnet'];
            const beforeWindow = await quoteAt({
                coin, network: 'mainnet', blockHeight: start - 12,
                chunked: false, paymentMode: 'native',
            });
            const inWindow = await quoteAt({
                coin, network: 'mainnet', blockHeight: start - 11,
                chunked: false, paymentMode: 'native',
            });
            assert.strictEqual(beforeWindow.sourceGas, 0, coin + ':before');
            assert.strictEqual(inWindow.sourceGas, sourceGas(CODE), coin + ':inside');
            assert.strictEqual(beforeWindow.constructorRuleLookahead, undefined, coin + ':before field');
            assert.strictEqual(inWindow.constructorRuleLookahead, true, coin + ':inside field');
            assert.match(inWindow.note, /overpayment below activation is accepted/);
            assert.match(inWindow.note, /underpayment at or above activation loses the fee/);
        }
    });

    it('quotes the same load-budget refusal twelve tip blocks before activation', async function () {
        const coin = 'BTC';
        const network = 'mainnet';
        const start = registry.get(GATE)[coin + ':' + network];
        const code = CODE;
        const configured = configureSuite(coin, network, start - 12);
        const loadResult = {
            success: false, gasUsed: 250000,
            error: 'out_of_gas: used 250001 of 250000', emittedActions: [],
        };
        configured.actionsCtx.vm.execute.resolves(loadResult);
        const quote = quoteContext(configured.indexer, loadResult);

        const answer = await quote.computeFeeQuote({
            action: 'DEPLOY',
            params: ['0', Buffer.from(code).toString('base64'), '250000', ''],
            source: SOURCE,
        });

        assert.strictEqual(answer.valid, false);
        assert.strictEqual(answer.error,
            'invalid: CODE_ENCODING (contract needs more than 250000 gas to load)');
        assert.strictEqual(configured.actionsCtx.vm.execute.callCount, 0,
            'a public quote must never enqueue work on the block VM');
        assert.strictEqual(quote.dryRunVm.execute.callCount, 1);
        assert.strictEqual(quote.dryRunVm.execute.firstCall.args[0].gasCeiling, 250000);

        const cached = await quote.computeFeeQuote({
            action: 'DEPLOY',
            params: ['0', Buffer.from(code).toString('base64'), '250000', ''],
            source: SOURCE,
        });
        assert.strictEqual(cached.error, answer.error);
        assert.strictEqual(quote.dryRunVm.execute.callCount, 1,
            'an identical height and code reuses the bounded quote-only verdict cache');
    });

    it('applies the pending quote cap before a DEPLOY load probe', async function () {
        const start = registry.get(GATE)['BTC:mainnet'];
        const configured = configureSuite('BTC', 'mainnet', start - 12);
        const quote = quoteContext(configured.indexer);
        quote._feeQuotePending = 8;

        const answer = await quote.computeFeeQuote({
            action: 'DEPLOY', params: paramsFor(true), source: SOURCE,
        });

        assert.strictEqual(answer.busy, true);
        assert.strictEqual(answer.retryable, true);
        assert.strictEqual(answer.valid, false);
        assert.strictEqual(configured.actionsCtx.vm.execute.callCount, 0);
        assert.strictEqual(quote.dryRunVm.execute.callCount, 0);
        assert.strictEqual(configured.indexer.indexerDb.getDeployChunksForAssembly.callCount, 0);
        assert.strictEqual(quote._feeQuotePending, 8);
    });

    it('answers busy without a price when the DEPLOY load probe times out', async function () {
        const start = registry.get(GATE)['BTC:mainnet'];
        const configured = configureSuite('BTC', 'mainnet', start - 12);
        const quote = quoteContext(configured.indexer);
        quote.dryRunVm.execute.returns(new Promise(() => {}));
        quote.util.withTimeout = sinon.stub().rejects(
            new Error('Watchdog timeout: feequote DEPLOY load probe exceeded 2500ms'));

        const answer = await quote.computeFeeQuote({
            action: 'DEPLOY', params: paramsFor(false), source: SOURCE,
        });

        assert.strictEqual(answer.busy, true);
        assert.strictEqual(answer.retryable, true);
        assert.strictEqual(answer.valid, false);
        assert.strictEqual(answer.requiredFeeSats, undefined);
        assert.strictEqual(answer.xchainFee, undefined);
        assert.strictEqual(quote._feeQuotePending, 0);
    });

    it('cancels a timed-out DEPLOY quote before a delayed decode can create a VM', async function () {
        const start = registry.get(GATE)['BTC:mainnet'];
        const configured = configureSuite('BTC', 'mainnet', start - 12);
        const quote = quoteContext(configured.indexer);
        const existingWorker = quote.dryRunVm;
        let releaseDecode;
        const decode = new Promise((resolve) => { releaseDecode = resolve; });
        quote.decodeDeployCodeBytes = sinon.stub().returns(decode);
        quote.dryRunVm.shutdown = sinon.stub().resolves();
        quote.util.withTimeout = sinon.stub().rejects(
            new Error('Watchdog timeout: feequote DEPLOY load probe exceeded 2500ms'));

        const answer = await quote.computeFeeQuote({
            action: 'DEPLOY', params: paramsFor(false), source: SOURCE,
        });
        assert.strictEqual(answer.busy, true);
        assert.strictEqual(quote._feeQuotePending, 0);
        assert.strictEqual(quote.dryRunVm, existingWorker);
        assert.strictEqual(existingWorker.shutdown.callCount, 0,
            'a quote that selected no VM cannot retire an existing worker');

        releaseDecode({ bytes: Buffer.byteLength(CODE), code: CODE });
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
        assert.strictEqual(quote.dryRunVm, existingWorker,
            'the abandoned quote neither replaced nor retired the existing VM');
        assert.strictEqual(configured.actionsCtx.vm.execute.callCount, 0);
        assert.strictEqual(quote._contractLoadQuoteCache, undefined,
            'the abandoned quote created no load-verdict cache');
    });

    it('does not retire another quote worker when a decode times out first', async function () {
        const start = registry.get(GATE)['BTC:mainnet'];
        const expected = await quoteAt({
            coin: 'BTC', network: 'mainnet', blockHeight: start - 11,
            chunked: false, paymentMode: 'native',
        });
        const configured = configureSuite('BTC', 'mainnet', start - 12);
        const quote = quoteContext(configured.indexer);
        let releaseDecode, enterSecond, releaseSecond;
        const delayedDecode = new Promise((resolve) => { releaseDecode = resolve; });
        const secondEntered = new Promise((resolve) => { enterSecond = resolve; });
        const secondRun = new Promise((resolve) => { releaseSecond = resolve; });
        let workerRetired = false;
        quote.decodeDeployCodeBytes = sinon.stub();
        quote.decodeDeployCodeBytes.onFirstCall().returns(delayedDecode);
        quote.decodeDeployCodeBytes.onSecondCall().resolves({
            bytes: Buffer.byteLength(CODE), code: CODE,
        });
        quote.dryRunVm.execute = sinon.stub().callsFake(async () => {
            enterSecond();
            await secondRun;
            if(workerRetired) throw new Error('VM worker has been shut down');
            return successfulLoad();
        });
        quote.dryRunVm.shutdown = sinon.stub().callsFake(async () => {
            workerRetired = true;
        });
        quote.util.withTimeout = sinon.stub().callsFake(async (promise) => {
            if(quote.util.withTimeout.callCount === 1){
                promise.catch(() => {});
                await secondEntered;
                throw new Error('Watchdog timeout: feequote DEPLOY load probe exceeded 2500ms');
            }
            return await promise;
        });

        const timedOut = quote.computeFeeQuote({
            action: 'DEPLOY', params: paramsFor(false), source: SOURCE,
        });
        while(quote.decodeDeployCodeBytes.callCount === 0)
            await new Promise((resolve) => setImmediate(resolve));
        const inTime = quote.computeFeeQuote({
            action: 'DEPLOY', params: paramsFor(false), source: SOURCE,
        });
        await secondEntered;
        const timedOutAnswer = await timedOut;
        releaseDecode({ bytes: Buffer.byteLength(CODE), code: CODE });
        releaseSecond();
        const inTimeAnswer = await inTime;

        assert.strictEqual(timedOutAnswer.busy, true);
        assert.strictEqual(workerRetired, false,
            'a quote with no selected VM cannot retire another quote worker');
        assert.strictEqual(inTimeAnswer.requiredFeeNative, expected.requiredFeeNative);
        assert.strictEqual(inTimeAnswer.gasCost, expected.gasCost);
    });

    it('keeps a timed-out started DEPLOY quote pending until VM shutdown finishes', async function () {
        const start = registry.get(GATE)['BTC:mainnet'];
        const configured = configureSuite('BTC', 'mainnet', start - 12);
        const quote = quoteContext(configured.indexer);
        let entered, finishRun;
        const enteredRun = new Promise((resolve) => { entered = resolve; });
        const run = new Promise((resolve) => { finishRun = resolve; });
        quote.dryRunVm.execute = sinon.stub().callsFake(async () => {
            entered();
            return await run;
        });
        quote.dryRunVm.shutdown = sinon.stub().callsFake(async () => await run);
        quote.util.withTimeout = sinon.stub().callsFake(async (promise) => {
            await enteredRun;
            promise.catch(() => {});
            throw new Error('Watchdog timeout: feequote DEPLOY load probe exceeded 2500ms');
        });

        let settled = false;
        const answerPromise = quote.computeFeeQuote({
            action: 'DEPLOY', params: paramsFor(false), source: SOURCE,
        }).then((answer) => { settled = true; return answer; });
        await enteredRun;
        await new Promise((resolve) => setImmediate(resolve));

        assert.strictEqual(settled, false);
        assert.strictEqual(quote._feeQuotePending, 1,
            'the slot remains occupied while the started VM run shuts down');
        assert.strictEqual(quote.dryRunVm, null, 'the shutting-down VM is detached');

        finishRun(successfulLoad());
        const answer = await answerPromise;
        assert.strictEqual(answer.busy, true);
        assert.strictEqual(quote._feeQuotePending, 0);
        assert.strictEqual(quote._contractLoadQuoteCache.size, 0,
            'the cancelled run did not cache its late result');
    });

    it('answers busy when another quote retires the dry-run VM during the probe', async function () {
        const start = registry.get(GATE)['BTC:mainnet'];
        const configured = configureSuite('BTC', 'mainnet', start - 12);
        const quote = quoteContext(configured.indexer);
        quote.dryRunVm.execute.rejects(new Error('VM worker has been shut down'));

        const answer = await quote.computeFeeQuote({
            action: 'DEPLOY', params: paramsFor(false), source: SOURCE,
        });

        assert.strictEqual(answer.busy, true);
        assert.strictEqual(answer.retryable, true);
        assert.strictEqual(answer.valid, false);
        assert.strictEqual(answer.requiredFeeSats, undefined);
        assert.strictEqual(configured.actionsCtx.vm.execute.callCount, 0);
        assert.strictEqual(quote._feeQuotePending, 0);
    });

    it('keeps a ledger load probe on the block VM while a quote is running', async function () {
        const start = registry.get(GATE)['BTC:mainnet'];
        const configured = configureSuite('BTC', 'mainnet', start - 12);
        let releaseQuote;
        let quoteRun = new Promise((resolve) => { releaseQuote = resolve; });
        const quote = quoteContext(configured.indexer);
        quote.dryRunVm.execute.returns(quoteRun);
        configured.actionsCtx.vm.execute.callsFake(async (opts) => {
            if(String(opts.contractAddress).endsWith(':0')) return await quoteRun;
            return successfulLoad();
        });

        const quotePromise = quote.computeFeeQuote({
            action: 'DEPLOY', params: paramsFor(false), source: SOURCE,
        });
        for(let i = 0; i < 8 && quote.dryRunVm.execute.callCount === 0 &&
            configured.actionsCtx.vm.execute.callCount === 0; i++)
            await new Promise((resolve) => setImmediate(resolve));

        const data = deployData({
            SOURCE, BLOCK_INDEX: start, BLOCK_TIME: 1900000000, ACTION_INDEX: 77,
        });
        await new Deploy(configured.actionsCtx).parse(paramsFor(false), data, null);

        assert.strictEqual(data.STATUS, 'valid');
        assert.strictEqual(quote.dryRunVm.execute.callCount, 1);
        assert.strictEqual(configured.actionsCtx.vm.execute.callCount, 1,
            'only the ledger probe may use the block VM');
        assert.strictEqual(configured.actionsCtx.vm.execute.firstCall.args[0].contractAddress,
            'C:BTC:77');

        releaseQuote(successfulLoad());
        await quotePromise;
    });

    it('matches quote and ledger load verdicts below and above the limit, inline and assembled', async function () {
        const start = registry.get(GATE)['BTC:mainnet'];
        const cases = [
            { label: 'below', result: successfulLoad(249999), valid: true },
            { label: 'above', result: {
                success: false, gasUsed: 250000,
                error: 'out_of_gas: used 250001 of 250000', emittedActions: [],
            }, valid: false },
        ];
        for(const chunked of [false, true]){
            const payable = await quoteAt({
                coin: 'BTC', network: 'mainnet', blockHeight: start,
                chunked, paymentMode: 'native', loadResult: successfulLoad(249999),
            });
            for(const c of cases){
                const quote = await quoteAt({
                    coin: 'BTC', network: 'mainnet', blockHeight: start,
                    chunked, paymentMode: 'native', loadResult: c.result,
                });
                const run = await runAt({
                    coin: 'BTC', network: 'mainnet', blockHeight: start,
                    chunked, paymentMode: 'native', payment: payable.requiredFeeNative,
                    loadResult: c.result,
                });
                const label = (chunked ? 'assembled:' : 'inline:') + c.label;
                assert.strictEqual(quote.valid !== false, c.valid, label + ':quote');
                assert.strictEqual(run.status === 'valid', c.valid, label + ':ledger');
                if(!c.valid)
                    assert.strictEqual(quote.error, run.status, label + ':error');
            }
        }
    });

    it('names least, chosen-limit and all-cases amounts for inline and assembled constructors', async function () {
        for(const coin of ['BTC', 'LTC', 'DOGE']){
            for(const chunked of [false, true]){
                for(const paymentMode of ['xchain', 'native']){
                    const start = registry.get(GATE)[coin + ':mainnet'];
                    const quote = await quoteAt({
                        coin, network: 'mainnet', blockHeight: start,
                        chunked, paymentMode, constructorParams: 'init',
                    });
                    assert.strictEqual(quote.leastGasCost, quote.gasCost);
                    assert.strictEqual(Number(quote.leastXchainFee), Number(quote.xchainFee));
                    assert.strictEqual(quote.constructorGasLimit, 100000);
                    assert.strictEqual(quote.constructorGasCeiling, 250000);
                    assert.ok(Number(quote.constructorLimitXchainFee) > Number(quote.leastXchainFee));
                    assert.ok(Number(quote.constructorCeilingXchainFee) > Number(quote.constructorLimitXchainFee));
                    if(paymentMode === 'native'){
                        assert.ok(Number(quote.constructorLimitRequiredFeeNative) > Number(quote.requiredFeeNative));
                        assert.ok(Number(quote.constructorCeilingRequiredFeeNative) >
                            Number(quote.constructorLimitRequiredFeeNative));
                        assert.strictEqual(quote.constructorFees.allCases.gasLimit, 250000);
                    }
                }
            }
        }
    });
});
