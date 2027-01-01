// Copyright (c) 2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const { makeUtil, makeDb, makeCtx, FEE_DEST } = require('../fee_quote.test/helpers/quote_ctx.js');
const { registry, UNARMED } = require('../../../../src/consensus/gate_registry.js');
const coinFee = require('../../../../src/consensus/contract_coin_fee.js');
const { nameDeniedFee } = require('../../../../src/actions/actions_class/preflight_fee_lane.js');
const fees = require('../../../../src/actions/execute/fees.js');
const deployFees = require('../../../../src/actions/deploy/fees.js');
const { priceCarrier } = require('../../../../src/actions/deploy/deploy_chunk/fees.js');
const { settleExecution } = require('../../../../src/actions/execute/settle.js');
const Actions = require('../../../../src/actions/index.js');

const START = 100;
const METERED = 'execute_native_metered_gas_activation.EXECUTE_NATIVE_METERED_GAS_ACTIVATION';
const REQUESTS = [
    { action: 'EXECUTE', params: ['0', '7', 'run'] },
    { action: 'DEPLOY', params: ['0', Buffer.from('module.exports = {};').toString('base64')] },
    { action: 'DEPLOY', params: ['4', 'hash', '0', '1', 'abcd'] },
    { action: 'BATCH', params: ['0', 'EXECUTE', '0', '7', 'run;EXECUTE', '0', '7', 'run'] },
];

function rig(tip){
    const util = makeUtil('LTC', FEE_DEST);
    util.config.NETWORK = 'regtest';
    const db = makeDb({ gasToken: null, blockIndex: tip, prices: { 'XCHAIN/USD': '1', 'LTC/USD': '1' } });
    db.getAddressBalances = async () => ({});
    const h = { util, config: util.config, indexerDb: db, decoderDb: {} };
    const { ctx } = makeCtx(util, db, { dryRun: { blockIndex: tip, xchainFee: '0.02',
        batchFees: [{ action: 'EXECUTE', xchainFee: '0.01' }, { action: 'EXECUTE', xchainFee: '0.01' }],
        subCommands: [{ action: 'EXECUTE', status: 'valid' }, { action: 'EXECUTE', status: 'valid' }] } });
    return { h, ctx, db };
}

function heights(){
    let prior;
    beforeEach(() => {
        prior = registry.getReadOverlay();
        registry.setReadOverlay((key, value) => key === coinFee.GATE
            ? { mainnet: UNARMED, testnet: UNARMED, regtest: START }
            : key === METERED ? { mainnet: UNARMED, testnet: UNARMED, regtest: 0 }
                : (prior ? prior(key, value) : value));
    });
    afterEach(() => registry.setReadOverlay(prior || ((key, value) => value)));
}

for(const [index, request] of REQUESTS.entries()){
    describe('Coin fee notice for ' + request.action + ' format ' + request.params[0] + ' #' + index + ' @regression @tier1', function () {
        heights();
        for(let tip = START - 24; tip <= START; tip++){
            it('quotes the payable fee and start height at tip ' + tip, async function () {
                const { ctx, h } = rig(tip);
                const quote = await ctx.computeFeeQuote({ ...request, source: 'caller' }, true);
                assert.notStrictEqual(quote.valid, false, quote.error);
                assert.ok(h.util.bcgt(quote.requiredFeeNative, 0));
                assert.strictEqual(quote.contractCoinFeeStartHeight, START);
                assert.match(quote.note, /from block 100/);
                assert.doesNotMatch(quote.note, /no native fee output is required/);
                const preflight = await nameDeniedFee(ctx, { denied: true }, { ...request, source: 'caller' });
                assert.strictEqual(preflight.feeModeNeeded, true);
                assert.strictEqual(preflight.contractCoinFeeStartHeight, START);
            });
        }
        for(const tip of [START - 48, START - 25]){
            it('keeps the earlier quote and preflight before notice at tip ' + tip, async function () {
                const { ctx } = rig(tip);
                const quote = await ctx.computeFeeQuote({ ...request, source: 'caller' }, true);
                assert.strictEqual(quote.requiredFeeNative, '0.00000000');
                assert.strictEqual(quote.contractCoinFeeStartHeight, undefined);
                const preflight = await nameDeniedFee(ctx, { denied: true }, { ...request, source: 'caller' });
                assert.strictEqual(preflight.denied, true);
                assert.strictEqual(preflight.feeModeNeeded, undefined);
            });
        }
    });
}

function executionData(tip, dryRun){
    return { SOURCE: 'caller', BLOCK_INDEX: tip, BLOCK_TIME: 1000, ACTION_INDEX: 5,
        TX_OUTPUTS: [], DRY_RUN: dryRun };
}

async function charge(h, data){
    const run = { data, error: null };
    await fees.chargeGasFee.call(h, run, { GAS_CEILING: 250000 });
    return run;
}

function deployment(data){
    return { data, code: 'module.exports = {};', error: null, skipBaseFee: false,
        paidFeePaymentMode: null, pendingDebits: [], gasLimit: 0 };
}

describe('Synthetic contract fee notice versus booking @regression @tier1', function () {
    heights();
    for(const tip of [START - 48, START - 25, START - 24, START - 1, START]){
        it('uses notice only for dry-run payment checks at tip ' + tip, async function () {
            const { h } = rig(tip);
            for(const dryRun of [false, true]){
                const due = tip >= (dryRun ? START - 24 : START);
                const data = executionData(tip, dryRun);
                assert.strictEqual(!!(await charge(h, data)).error, due, 'EXECUTE');
                const run = deployment(data);
                await deployFees.priceDeployment(h, run);
                await deployFees.validateFeePayment(h, run);
                assert.strictEqual(!!run.error, due, 'DEPLOY');
                assert.strictEqual(!!(await priceCarrier(h, { ...data, CODE_PART: 'abcd' }, null)).error, due, 'part');
            }
        });
    }

    it('retains a positive metered fee through the real dry-run engine before activation', async function () {
        const { h, ctx, db } = rig(START - 24);
        let rollbacks = 0, processed;
        Object.assign(db, { beginTransaction: async () => {}, rollbackTransaction: async () => { rollbacks++; },
            currentTxEpoch: () => 0, runInDryRunEpoch: (epoch, fn) => fn(), getFeeRecord: async () => null,
            createContractExecution: async () => {}, createFeeRecord: async () => {},
            updateBalances: async () => {}, updateTokens: async () => {} });
        h.mapper = { createMappings: async () => {} };
        h.util.processTransactionLedgerChanges = async () => {};
        ctx.processTransaction = async tx => {
            processed = tx;
            const data = { ...executionData(tx.block_index, tx.dry_run), TX_OUTPUTS: tx.tx_outputs,
                FEE_PROBE: tx.fee_probe, ACTION: 'EXECUTE' };
            const run = await charge(h, data);
            Object.assign(run, { gasUsed: 2000, execCeiling: 250000, nestedGasUnused: 0, emittedCount: 0, vmError: null });
            await settleExecution.call(h, run);
            return { ...data, STATUS: run.error || 'valid' };
        };
        const run = await Actions.prototype.dryRunAction.call(ctx, { ...REQUESTS[0], source: 'caller',
            probeFeeDestination: FEE_DEST, feeProbe: true, timeoutMs: 1000 });
        assert.strictEqual(run.error, null);
        assert.strictEqual(run.status, 'valid');
        assert.strictEqual(run.xchainFee, '0.02');
        assert.strictEqual(processed.block_index, START - 24);
        assert.strictEqual(rollbacks, 1);
    });
});

describe('Static execution quotes share the coin fee notice @regression @tier1', function () {
    heights();
    for(const tip of [START - 48, START - 25, START - 24, START - 1, START]){
        it('prices a legacy EXECUTE at tip ' + tip, async function () {
            const prior = registry.getReadOverlay();
            registry.setReadOverlay((key, value) => key === METERED
                ? { mainnet: UNARMED, testnet: UNARMED, regtest: UNARMED } : prior(key, value));
            const { ctx } = rig(tip);
            const quote = await ctx.computeFeeQuote({ ...REQUESTS[0], source: 'caller' });
            assert.notStrictEqual(quote.valid, false, quote.error);
            assert.strictEqual(quote.requiredFeeNative, tip < START - 24 ? '0.00000000' : '0.01000000');
            assert.strictEqual(quote.contractCoinFeeStartHeight, tip < START - 24 ? undefined : START);
        });
    }
});

for(const commands of [['ISSUE', 'ISSUE'], ['ISSUE', 'EXECUTE'], ['EXECUTE', 'EXECUTE']]){
    describe('BATCH coin fee notice for ' + commands.join(' plus ') + ' @regression @tier1', function () {
        heights();
        for(const tip of [START - 25, START - 24, START - 1, START]){
            it('limits the notice to the contract share at tip ' + tip, async function () {
                const { ctx } = rig(tip);
                const batchFees = commands.map(action => ({ action, xchainFee: '0.01' }));
                ctx.dryRunAction = async () => ({ blockIndex: tip, blockTime: 1000,
                    status: 'valid', error: null, xchainFee: '0.02', batchFees,
                    subCommands: commands.map(action => ({ action, status: 'valid' })) });
                const params = '0|' + commands.map(action => action === 'ISSUE'
                    ? 'ISSUE|0|TOKEN|1' : 'EXECUTE|0|7|run').join(';');
                const quote = await ctx.computeFeeQuote({ action: 'BATCH', params, source: 'caller' }, true);
                if(!commands.includes('EXECUTE')){
                    const prior = registry.getReadOverlay();
                    registry.setReadOverlay((key, value) => key === coinFee.GATE
                        ? { mainnet: UNARMED, testnet: UNARMED, regtest: UNARMED } : prior(key, value));
                    try {
                        const previous = await ctx.computeFeeQuote({ action: 'BATCH', params, source: 'caller' }, true);
                        assert.deepStrictEqual(quote, previous);
                    } finally { registry.setReadOverlay(prior); }
                    assert.strictEqual(quote.requiredFeeNative, '0.02000000');
                    assert.strictEqual(quote.gasTokenAbsent, true);
                    assert.strictEqual(quote.contractCoinFeeStartHeight, undefined);
                } else {
                    const due = tip >= START - 24;
                    const expected = due ? '0.02000000' : commands[0] === 'ISSUE' ? '0.01000000' : '0.00000000';
                    assert.strictEqual(quote.requiredFeeNative, expected);
                    assert.strictEqual(quote.contractCoinFeeStartHeight, due ? START : undefined);
                    assert.strictEqual(quote.gasTokenAbsent, due ? undefined : true);
                    if(due) assert.match(quote.note, /EXECUTE share.*from block 100/);
                    else assert.doesNotMatch(quote.note, /from block/);
                }
            });
        }
    });
}

describe('Missing oracle price during the coin fee notice @regression @tier1', function () {
    heights();
    for(const [index, request] of REQUESTS.entries()){
        it('explains the start height for an unpriced quote #' + index, async function () {
            for(const tip of [START - 24, START - 1]){
                for(const pair of ['LTC/USD', 'XCHAIN/USD']){
                    const { ctx, db } = rig(tip);
                    db.getLatestPrice = async name => name === pair ? null : { price: '1', roundNumber: 7 };
                    const quote = await ctx.computeFeeQuote({ ...request, source: 'caller' }, true);
                    assert.strictEqual(quote.valid, false);
                    assert.match(quote.error, /no current oracle price/);
                    assert.ok(quote.error.includes(pair));
                    assert.match(quote.error, /fee applies from block 100/);
                    assert.strictEqual(quote.requiredFeeNative, undefined);
                }
            }
        });
    }

});

describe('Missing oracle price in a synthetic contract run @regression @tier1', function () {
    heights();
    it('explains the notice in a dry-run refusal without changing booking', async function () {
        for(const tip of [START - 25, START - 24, START - 1, START]){
            const { h, ctx, db } = rig(tip);
            db.getLatestPrice = async () => null;
            const data = { ...executionData(tip, true), TX_OUTPUTS: [{ address: FEE_DEST, value: '1' }] };
            const run = await charge(h, data);
            ctx.dryRunAction = async () => ({ blockIndex: tip, blockTime: 1000,
                status: run.error || 'valid', error: null, xchainFee: null });
            const result = await Actions.prototype.computeFeeQuoteDryRun.call(ctx, { ...REQUESTS[0], source: 'caller' });
            if(tip >= START - 24 && tip < START){
                assert.strictEqual(result.valid, false);
                assert.match(result.error, /no current oracle price.*fee applies from block 100/);
            } else {
                assert.doesNotMatch(result.error || '', /fee applies from block/);
            }
            const booked = await charge(h, { ...data, DRY_RUN: false });
            assert.strictEqual(!!booked.error, tip >= START);
        }
    });
});

describe('Missing batch contract price in a dry run @regression @tier1', function () {
    heights();
    it('names only the EXECUTE share while preserving the handler status', async function () {
        for(const tip of [START - 24, START - 1]){
            const { h, ctx, db } = rig(tip);
            db.getLatestPrice = async () => null;
            const run = await charge(h, { ...executionData(tip, true),
                TX_OUTPUTS: [{ address: FEE_DEST, value: '1' }] });
            ctx.dryRunAction = async () => ({ blockIndex: tip, blockTime: 1000,
                status: run.error, error: null, xchainFee: null,
                subCommands: [{ action: 'ISSUE', status: 'valid' }, { action: 'EXECUTE', status: run.error }] });
            const result = await Actions.prototype.computeFeeQuoteDryRun.call(ctx, {
                action: 'BATCH', params: '0|ISSUE|0|TOKEN|1;EXECUTE|0|7|run', source: 'caller' });
            assert.strictEqual(result.valid, false);
            assert.strictEqual(result.status, run.error);
            assert.match(result.error, /no current oracle price.*EXECUTE share.*fee applies from block 100/);
        }
    });
});

for(const tokenPresent of [false, true]){
    describe('Oracle refusal outside the contract notice with token ' + tokenPresent + ' @regression @tier1', function () {
        heights();
        it('keeps an ordinary batch oracle error free of the contract start height', async function () {
            const { ctx, db } = rig(START - 24);
            db.getLatestPrice = async () => null;
            if(tokenPresent) db.getTokenInfo = async () => ({ TICK_ID: 1 });
            const action = tokenPresent ? 'EXECUTE' : 'ISSUE';
            ctx.dryRunAction = async () => ({ blockIndex: START - 24, blockTime: 1000,
                status: 'valid', error: null, xchainFee: '0.01',
                batchFees: [{ action, xchainFee: '0.01' }], subCommands: [{ action, status: 'valid' }] });
            const quote = await ctx.computeFeeQuote({ action: 'BATCH', params: '0|' + action + '|0|7|run', source: 'caller' }, true);
            assert.strictEqual(quote.valid, false);
            assert.match(quote.error, /no current oracle price/);
            assert.doesNotMatch(quote.error, /from block/);
            assert.strictEqual(quote.contractCoinFeeStartHeight, undefined);
            ctx.dryRunAction = async () => ({ blockIndex: START - 24, blockTime: 1000,
                status: quote.error, error: null, xchainFee: null,
                subCommands: [{ action, status: quote.error }] });
            const raw = await Actions.prototype.computeFeeQuoteDryRun.call(ctx, { action: 'BATCH', params: '0|' + action + '|0|7|run' });
            assert.strictEqual(raw.error, quote.error);
        });
    });
}
