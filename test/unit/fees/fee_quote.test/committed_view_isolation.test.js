// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const Actions       = require('../../../../src/actions/index.js');
const PreflightMemo = require('../../../../src/chain/preflight_memo.js');
const gateRegistry  = require('../../../../src/consensus/gate_registry.js');
const { NOT_ADMITTED_BEFORE_LAUNCH } = require('../../../../src/actions/actions_class/dry_run_support.js');
const { makeUtil, makeCtx, FEE_DEST } = require('./helpers/quote_ctx.js');

const PRICES = { 'XCHAIN/USD': '1.00000000', 'LTC/USD': '100.00000000' };
const CODE_B64 = Buffer.from('x', 'utf8').toString('base64');
const EXECUTE_METER_ENV = 'XC_EXECUTE_NATIVE_METERED_GAS_REGTEST_ACTIVATION';
const MAINNET_LAUNCH = gateRegistry.get('mainnet_launch_activation.MAINNET_LAUNCH_ACTIVATION').mainnet;

function deferred(){
    let resolve;
    let promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
}

function committedView({ getTokenInfo, blockIndex = 100, blockTime = 1000 } = {}){
    return {
        suppressIndexIdCreation: true,
        getLatestBlockIndex: async () => blockIndex,
        getBlockTime: async () => blockTime,
        getTokenInfo: getTokenInfo || (async () => ({ TICK_ID: 1 })),
        getLatestPrice: async (pair) => ({
            price: PRICES[pair], roundNumber: 7, block_timestamp: blockTime
        })
    };
}

function trappedRawDb(view){
    let raw = {
        apiView: () => view,
        getLatestBlockIndex: async () => { throw new Error('raw tip read'); },
        getBlockTime: async () => { throw new Error('raw time read'); },
        getTokenInfo: async () => { throw new Error('raw token read'); },
        getLatestPrice: async () => { throw new Error('raw price read'); }
    };
    Object.defineProperty(raw, 'suppressIndexIdCreation', {
        configurable: true,
        get: () => false,
        set: () => { throw new Error('raw suppression write'); }
    });
    return raw;
}

function preflightCtx(raw){
    let util = makeUtil('BTC', FEE_DEST);
    return {
        config: util.config,
        util,
        indexerDb: raw,
        actionAliases: {},
        _preflightMemo: new PreflightMemo(4),
        _feeQuotePending: 0,
        dryRunAction: async () => ({
            blockIndex: 100, blockTime: 1000, status: 'valid', error: null,
            xchainFee: '0', sourceFeeBalance: null
        }),
        nativeFeeMandatory: Actions.prototype.nativeFeeMandatory,
        batchProbeForbiddenSubAction: Actions.prototype.batchProbeForbiddenSubAction,
        computePreflight: Actions.prototype.computePreflight
    };
}

async function testStaticQuoteCommittedView(){
    let util = makeUtil('LTC', FEE_DEST);
    let raw = trappedRawDb(committedView({}));
    let { ctx, calls } = makeCtx(util, raw);
    let quote = await ctx.computeFeeQuote.call(ctx, {
        action: 'DEPLOY', params: ['0', CODE_B64, '500000', ''], source: 'src'
    });

    assert.strictEqual(calls.dryRuns, 0);
    assert.strictEqual(quote.blockIndex, 100);
    assert.strictEqual(quote.blockTime, 1000);
    assert.strictEqual(quote.sourceGas, 1);
    assert.strictEqual(quote.requiredFeeSats, 1000110);
    assert.strictEqual(raw.suppressIndexIdCreation, false);
    await assert.rejects(() => raw.getLatestBlockIndex(), /raw tip read/);
    assert.throws(() => { raw.suppressIndexIdCreation = true; }, /raw suppression write/);
}

async function testOverlappingGasProbes(){
    let first = deferred(), second = deferred(), calls = 0;
    let view = committedView({
        getTokenInfo: async () => (++calls === 1 ? first.promise : second.promise)
    });
    let raw = trappedRawDb(view);
    let { ctx } = makeCtx(makeUtil('LTC', FEE_DEST), raw);

    let a = ctx.gasTokenPresent.call(ctx, 100, null);
    let b = ctx.gasTokenPresent.call(ctx, 100, null);
    assert.strictEqual(raw.suppressIndexIdCreation, false);
    first.resolve({ TICK_ID: 1 });
    assert.strictEqual(await a, true);
    assert.strictEqual(raw.suppressIndexIdCreation, false);
    second.resolve({ TICK_ID: 1 });
    assert.strictEqual(await b, true);
    assert.strictEqual(raw.suppressIndexIdCreation, false);
}

async function testMeteredExecuteFailure(){
    const prior = process.env[EXECUTE_METER_ENV];
    process.env[EXECUTE_METER_ENV] = '0';
    let raw = trappedRawDb(committedView());
    let { ctx } = makeCtx(makeUtil('LTC', FEE_DEST), raw, { dryRun: { throws: true } });
    let quote;
    try {
        quote = await ctx.computeFeeQuote.call(ctx, {
            action: 'EXECUTE', params: ['0', 'contract', 'method'], source: 'src'
        }, true);
    } finally {
        if(prior === undefined) delete process.env[EXECUTE_METER_ENV];
        else process.env[EXECUTE_METER_ENV] = prior;
    }
    assert.strictEqual(quote.noVerdict, true);
    assert.strictEqual(quote.blockIndex, 100);
    assert.strictEqual(quote.blockTime, 1000);
}

async function testMainnetLaunchGate(){
    let view = committedView({ blockTime: MAINNET_LAUNCH - 1 });
    let raw = trappedRawDb(view);
    let { ctx } = makeCtx(makeUtil('BTC', FEE_DEST), raw);
    ctx.config['NETWORK'] = 'mainnet';
    let quote = await ctx.computeFeeQuote.call(ctx,
        { action: 'COINPAY', params: ['0', '42'], source: 'src' });
    assert.strictEqual(quote.valid, false);
    assert.strictEqual(quote.error, NOT_ADMITTED_BEFORE_LAUNCH);
}

async function testPreflightMemoTip(){
    let ctx = preflightCtx(trappedRawDb(committedView()));
    let result = await ctx.computePreflight.call(ctx,
        { action: 'SEND', params: ['0', 'TEST', '1', 'dest'], source: 'src' });
    assert.strictEqual(result.valid, true);
    assert.strictEqual(result.blockIndex, 100);
}

async function testFeeScheduleCommittedView(){
    let view = committedView();
    let raw = trappedRawDb(view);
    let util = makeUtil('LTC', FEE_DEST);
    let priceDb;
    util.getFeeOraclePrices = async (db) => {
        priceDb = db;
        return { xchainUsdPrice: '1', coinUsdPrice: '100', oracleRound: 7 };
    };
    let schedule = await Actions.prototype.getFeeSchedule.call({
        config: util.config, util, indexerDb: raw
    });
    assert.strictEqual(schedule.blockIndex, 100);
    assert.strictEqual(schedule.blockTime, 1000);
    assert.strictEqual(priceDb, view);
}

async function testPriceFeeQuoteCommittedView(){
    let raw = trappedRawDb(committedView());
    let util = makeUtil('LTC', FEE_DEST);
    let quote = await Actions.prototype.priceFeeQuote.call({
        config: util.config, util, indexerDb: raw
    }, {}, '1.00000000');
    assert.strictEqual(quote.requiredFeeSats, 1000000);
    assert.strictEqual(quote.oracleRound, 7);
}

describe('fee quote committed database view @regression @tier1', function () {
    it('routes a static quote tip, time, token and price reads through the committed view', testStaticQuoteCommittedView);
    it('keeps the raw suppression flag untouched across overlapping GAS probes', testOverlappingGasProbes);
    it('uses the committed tip and time when a metered EXECUTE dry run throws', testMeteredExecuteFailure);
    it('uses the committed view for a mainnet launch-gate decision', testMainnetLaunchGate);
    it('uses the committed view for the preflight memo tip lookup', testPreflightMemoTip);
    it('uses the committed view for fee schedule height, time and prices', testFeeScheduleCommittedView);
    it('uses the committed view when pricing must look up its own tip', testPriceFeeQuoteCommittedView);
});
