// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Actions = require('../../../../src/actions/index.js');
const { apiKeyGate } = require('../../../../src/api/auth_gate.js');
const { buildFeesRpc } = require('../../../../src/api/rpc/fees.js');
const { makeUtil, makeDb, makeCtx, FEE_DEST } = require('./helpers/quote_ctx.js');

const EXECUTE_GATE = 'XC_EXECUTE_NATIVE_METERED_GAS_REGTEST_ACTIVATION';
const DOGE_PRICES = { 'XCHAIN/USD': '1.00000000', 'DOGE/USD': '0.10000000' };
const WIRE = '0|DEPOSIT|0|JDOG|1|7;EXECUTE|0|7|claim';
const API_SOURCE = fs.readFileSync(path.resolve(__dirname, '../../../../src/api.js'), 'utf8');

function productionGatedExecMethods(){
    const match = API_SOURCE.match(/const GATED_EXEC_METHODS = new Set\(\[([\s\S]*?)\]\);/);
    assert(match, 'src/api.js must declare GATED_EXEC_METHODS');
    return new Set(Array.from(match[1].matchAll(/['"]([^'"]+)['"]/g), value => value[1]));
}

function batchRun(fees, extra){
    return Object.assign({ status: 'valid', xchainFee: null, batchFees: fees,
        subCommands: [{ action: 'DEPOSIT', status: 'valid' }, { action: 'EXECUTE', status: 'valid' }] }, extra);
}

async function quoteAt(activation, dryRun, feeOutputSats, gasToken, exact){
    const before = process.env[EXECUTE_GATE];
    if(activation === null) delete process.env[EXECUTE_GATE];
    else process.env[EXECUTE_GATE] = String(activation);
    try {
        let util = makeUtil('DOGE', FEE_DEST);
        let dbOptions = { prices: DOGE_PRICES, blockIndex: 100 };
        if(gasToken !== undefined) dbOptions.gasToken = gasToken;
        let built = makeCtx(util, makeDb(dbOptions), { dryRun });
        let request = { action: 'BATCH', params: WIRE, source: 'src' };
        if(feeOutputSats !== undefined) request.feeOutputSats = feeOutputSats;
        built.ctx.computeFeeQuoteExact = Actions.prototype.computeFeeQuoteExact;
        let rpc = buildFeesRpc({
            indexer: { indexerDb: built.ctx.indexerDb, actions: built.ctx },
            ENABLE_DRYRUN: false,
            GATED_EXEC_METHODS: productionGatedExecMethods()
        });
        let quote = exact
            ? await rpc.feequoteexact(request)
            : await rpc.feequote(request);
        return { quote, built, util };
    } finally {
        if(before === undefined) delete process.env[EXECUTE_GATE];
        else process.env[EXECUTE_GATE] = before;
    }
}

function exactGate(apiKey){
    let status = null, passed = false;
    let res = {
        status(code){ status = code; return this; },
        json(){ return this; }
    };
    apiKeyGate({
        INDEXER_API_KEY: 'secret', ALLOW_UNAUTHED: false,
        WRITE_METHODS: new Set(), FEDERATION_READ_METHODS: new Set(),
        GATED_EXEC_METHODS: productionGatedExecMethods()
    })({ body: { id: 1, method: 'feequoteexact' }, headers: { 'x-api-key': apiKey || '' } },
        res, () => { passed = true; });
    return { status, passed };
}

async function validateLegs(util, sats, executeFee){
    let db = makeDb({ prices: DOGE_PRICES, blockIndex: 100 });
    let data = { BLOCK_INDEX: 100, BLOCK_TIME: 1000, TX_OUTPUTS: [
        { address: FEE_DEST, value: util.bcdiv(sats, 100000000, 8) }],
        BATCH_VALUE_LEDGER: { nativeFeeConsumed: '0' } };
    let first = await util.validateNativeCoinFee(data, { AMOUNT: '1.00000000' }, db, data.TX_OUTPUTS);
    let second = await util.validateNativeCoinFee(data, { AMOUNT: executeFee || '0.01000000' }, db, data.TX_OUTPUTS);
    return { first, second };
}

describe('mandatory-native BATCH fee quote @regression @tier1', function () {
    it('quotes DOGE DEPOSIT then EXECUTE at or above the exact accepted boundary', async function () {
        let run = batchRun([{ action: 'DEPOSIT', xchainFee: '1' }, { action: 'EXECUTE', xchainFee: '9' }]);
        let { quote, util } = await quoteAt(100, run, undefined, undefined, true);
        let floorSats = Number(util.bcformat(util.bcmul(quote.minAcceptable, 100000000, 0), 0));
        let recommended = await validateLegs(util, quote.requiredFeeSats, '0.01000000');
        let exact = await validateLegs(util, floorSats, '0.01000000');
        let short = await validateLegs(util, floorSats - 1, '0.01000000');
        assert(quote.requiredFeeSats >= floorSats, 'the recommendation never sits below the floor');
        assert.strictEqual(recommended.first.valid, true);
        assert.strictEqual(recommended.second.valid, true);
        assert.strictEqual(exact.first.valid, true);
        assert.strictEqual(exact.second.valid, true);
        assert.strictEqual(short.second.valid, false);
        assert.strictEqual(quote.xchainFee, '1.01000000');
        let airdropRun = batchRun([{ action: 'AIRDROP', xchainFees: ['1', '1'] }],
            { subCommands: [{ action: 'AIRDROP', status: 'valid' }] });
        let airdrop = await quoteAt(100, airdropRun, undefined, undefined, true);
        assert.strictEqual(airdrop.quote.xchainFee, '2.00000000');
        assert.strictEqual(airdrop.quote.minAcceptable, '19.50000000');
        assert(Number(airdrop.quote.requiredFeeNative) >= 19.5, 'the AIRDROP recommendation clears its floor');
    });
});

describe('mandatory-native BATCH fee quote @regression @tier1', function () {
    it('uses one literal-wire run and its sequential second-leg fee', async function () {
        let run = batchRun([{ action: 'DEPOSIT', xchainFee: '1' }, { action: 'SEND', xchainFee: '7' }]);
        let { quote, built } = await quoteAt(100, run, undefined, undefined, true);
        assert.strictEqual(built.calls.dryRuns, 1);
        assert.strictEqual(built.calls.dryRunArgs.rawData, 'BATCH|' + WIRE);
        assert.strictEqual(built.calls.dryRunArgs.batchFeeQuote, true);
        assert.strictEqual(built.calls.dryRunArgs.batchFeeQuoteExact, true);
        assert.strictEqual(quote.xchainFee, '8.00000000');
    });

    it('public feequote refuses BATCH EXECUTE while the gated exact quote keeps DEPOSIT then EXECUTE quotable', async function () {
        let run = batchRun([{ action: 'DEPOSIT', xchainFee: '1' }, { action: 'EXECUTE', xchainFee: '0.5' }]);
        assert.deepStrictEqual(exactGate(), { status: 401, passed: false });
        assert.deepStrictEqual(exactGate('secret'), { status: null, passed: true });
        let below = await quoteAt(101, run, undefined, undefined, true);
        let publicQuote = await quoteAt(100, run);
        let active = await quoteAt(100, run, undefined, undefined, true);
        assert.strictEqual(below.quote.denied, true);
        assert.strictEqual(below.quote.deniedSubAction, 'EXECUTE');
        assert.strictEqual(below.built.calls.dryRuns, 0);
        assert.strictEqual(publicQuote.quote.denied, true);
        assert.strictEqual(publicQuote.quote.deniedSubAction, 'EXECUTE');
        assert.strictEqual(publicQuote.built.calls.dryRuns, 0);
        assert.strictEqual(active.quote.xchainFee, '1.01000000');
        assert.strictEqual(active.quote.gasSafetyMarginPercent, undefined);
        assert.strictEqual(active.built.calls.dryRunArgs.guardInert, true);

        let outOfGasRun = batchRun([{ action: 'DEPOSIT', xchainFee: '1' },
            { action: 'EXECUTE', xchainFee: '0.01' }], { subCommands: [
            { position: 0, action: 'DEPOSIT', status: 'valid' },
            { position: 1, action: 'EXECUTE', status: 'out_of_resource' }
        ] });
        let outOfGas = await quoteAt(100, outOfGasRun, undefined, undefined, true);
        assert.strictEqual(outOfGas.quote.subCommands[1].status, 'out_of_resource');
        assert.match(outOfGas.quote.note, /standalone EXECUTE/);

        let absent = await quoteAt(100, run, undefined, null, true);
        assert.strictEqual(absent.quote.xchainFee, active.quote.xchainFee);
    });

    it('returns no-verdict for an incomplete whole-batch run', async function () {
        let run = batchRun(null, { status: null, error: 'handler threw: timed out' });
        let { quote } = await quoteAt(100, run, undefined, undefined, true);
        assert.strictEqual(quote.valid, null);
        assert.strictEqual(quote.noVerdict, true);
        assert.strictEqual(quote.requiredFeeSats, undefined);
        let invalidRun = batchRun(null, { status: 'invalid: COMMAND (empty)', error: null });
        let invalid = await quoteAt(100, invalidRun, undefined, undefined, true);
        assert.strictEqual(invalid.quote.valid, false);
        assert.strictEqual(invalid.quote.noVerdict, undefined);
    });

    it('keeps XEXEC and non-pricing sub-commands refused', async function () {
        let util = makeUtil('DOGE', FEE_DEST);
        let top = makeCtx(util, makeDb({ prices: DOGE_PRICES }));
        let xexec = await top.ctx.computeFeeQuote.call(top.ctx,
            { action: 'XEXEC', params: '0|x', source: 'src' });
        let forbidden = await top.ctx.computeFeeQuote.call(top.ctx,
            { action: 'BATCH', params: '0|DEPLOY|0|code', source: 'src' });
        let guardedRun = batchRun([], { subCommands: [
            { action: 'SEND', status: null, refused: 'controller guard not run' }] });
        let guarded = await quoteAt(100, guardedRun, undefined, undefined, true);
        assert.strictEqual(xexec.supported, false);
        assert.strictEqual(forbidden.deniedSubAction, 'DEPLOY');
        assert.strictEqual(guarded.quote.deniedSubAction, 'SEND');
        assert.strictEqual(top.calls.dryRuns, 0);
    });
});

describe('BATCH quote dispatch exception @regression @tier1', function () {
    it('allows only EXECUTE through the quote-specific pre-scan', function () {
        let util = makeUtil('DOGE', FEE_DEST);
        let ctx = makeCtx(util, makeDb({ prices: DOGE_PRICES })).ctx;
        assert.strictEqual(ctx.batchProbeForbiddenSubAction(['0', 'EXECUTE|0|7|m']), 'EXECUTE');
        assert.strictEqual(ctx.batchProbeForbiddenSubAction(['0', 'EXECUTE|0|7|m'], false), 'EXECUTE');
        assert.strictEqual(ctx.batchProbeForbiddenSubAction(['0', 'EXECUTE|0|7|m'], true), null);
        assert.strictEqual(ctx.batchProbeForbiddenSubAction(['0', 'XEXEC|0|7|m'], true), 'XEXEC');
        assert.strictEqual(Actions.isBatchProbeForbiddenSubAction('EXECUTE'), true);
    });
});
