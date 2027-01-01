// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md.
//
// The public pre-flight where XCHAIN and the coin can both pay the protocol fee: what decides
// the settlement, what a caller that names none is told, and that nothing of it reaches BTC or
// a block well below the height. The dry-run engine is a stub that answers per settlement.

'use strict';

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');

const Utility       = require('../../../src/utility.js');
const Actions       = require('../../../src/actions/index.js');
const PreflightMemo = require('../../../src/chain/preflight_memo.js');
const { withXchainFeeHeight, NEVER } = require('../../helpers/xchain_fee_height.js');

const FEE_DEST = 'feeDestinationAddr111111111111111';
const NO_FUNDS = 'invalid: insufficient funds (FEE)';
const HEIGHT   = 100;
const ISSUE    = { action: 'ISSUE', params: '0|NEWTICK', source: 'payer' };
const GUARD    = 'invalid: ' + new Utility().guardInertError(7, { actionClass: 'trade' });
// The last tip that still answers silence with the coin default, an hour of blocks before HEIGHT
const QUIET    = { LTC: HEIGHT - 25, DOGE: HEIGHT - 61 };

// `xchain` and `native` are what the engine answers without and with a fee output.
function makeCtx(coin, { xchain = {}, native = {}, tips = [HEIGHT], token = true, runTip } = {}){
    const util = new Utility();
    util.config['COIN']    = coin;
    // Exercise the XCHAIN fee rule while the contract coin fee gate is unarmed.
    util.config['NETWORK'] = 'mainnet';
    util.config['ADDRESS'] = Object.assign({}, util.config['ADDRESS'] || {}, { FEE_DESTINATION: FEE_DEST });
    const runs = [], tokenReads = [], priced = [];
    let tipReads = 0;
    const ctx = {
        config: util.config, util, actionAliases: {}, _feeQuotePending: 0,
        _preflightMemo: new PreflightMemo(16),
        indexerDb: { getLatestBlockIndex: async () => tips[Math.min(tipReads++, tips.length - 1)], apiView(){ return this; } },
        gasTokenPresent: async (blockIndex) => { tokenReads.push(blockIndex); return typeof token === 'function' ? token(blockIndex) : token; },
        dryRunAction: async (args) => {
            runs.push(args);
            const paid = args.probeFeeDestination || (args.feeOutputs || []).some((output) => output.address === FEE_DEST);
            return Object.assign({ blockIndex: runTip || tips[tips.length - 1], blockTime: 1000, status: 'valid', error: null,
                xchainFee: '1', sourceFeeBalance: '5' }, paid ? native : xchain);
        },
        nativeFeeMandatory: Actions.prototype.nativeFeeMandatory,
        batchProbeForbiddenSubAction: Actions.prototype.batchProbeForbiddenSubAction,
        staticProtocolFee: async (...args) => { priced.push(args); return { gasCost: 200, xchainFee: '2' }; },
        computePreflight: Actions.prototype.computePreflight,
    };
    return { ctx, runs, tokenReads, priced };
}

const opened = (fn) => withXchainFeeHeight(HEIGHT, fn);

for(const coin of ['LTC', 'DOGE']){
    describe(coin + ' public pre-flight from the all-chains XCHAIN fee height @regression @tier1', function(){

        it('never answers valid to a caller that does not say how it pays', async () => opened(async () => {
            const { ctx, runs } = makeCtx(coin);
            const answer = await ctx.computePreflight(ISSUE);
            const told = "invalid: FEE (1.00000000 XCHAIN is taken from the balance unless the transaction pays the fee address in " +
                coin + "; ask again with feeMode 'xchain' or 'native')";
            assert.deepStrictEqual([answer.valid, answer.status, answer.error], [false, told, told]);
            assert.deepStrictEqual([answer.feeModeNeeded, answer.feeMode, answer.xchainFee, answer.feeTick, answer.feeAffordable],
                [true, 'xchain', '1.00000000', 'XCHAIN', true]);
            assert.strictEqual(runs[0].probeFeeDestination, null);
        }));

        it('names no amount it does not know, and still refuses', async () => opened(async () => {
            const { ctx } = makeCtx(coin, { xchain: { xchainFee: null } });
            const answer = await ctx.computePreflight(ISSUE);
            assert.strictEqual(answer.valid, false);
            assert.match(answer.status, /^invalid: FEE \(an XCHAIN fee is taken/);
        }));

        it('stays valid for a silent caller where the action costs nothing', async () => opened(async () => {
            const { ctx } = makeCtx(coin, { xchain: { xchainFee: '0' } });
            const answer = await ctx.computePreflight(ISSUE);
            assert.deepStrictEqual([answer.valid, answer.status, answer.feeModeNeeded], [true, 'valid', undefined]);
        }));

        it('hands every other refusal through unchanged', async () => opened(async () => {
            const { ctx, runs } = makeCtx(coin, { xchain: { status: 'invalid: TICK (reserved)', xchainFee: null } });
            const answer = await ctx.computePreflight(ISSUE);
            assert.deepStrictEqual([answer.valid, answer.status, answer.feeModeNeeded], [false, 'invalid: TICK (reserved)', undefined]);
            assert.strictEqual(runs.length, 1);
        }));

        it('answers a named mode with that mode, the amount and the token', async () => opened(async () => {
            for(const feeMode of ['xchain', 'native']){
                const { ctx, runs, tokenReads } = makeCtx(coin);
                const answer = await ctx.computePreflight({ ...ISSUE, feeMode });
                assert.deepStrictEqual([answer.valid, answer.feeMode, answer.xchainFee, answer.feeTick, answer.feeModeNeeded],
                    [true, feeMode, '1.00000000', 'XCHAIN', undefined]);
                assert.strictEqual(runs[0].probeFeeDestination, feeMode === 'native' ? FEE_DEST : null);
                assert.deepStrictEqual(tokenReads, []);
            }
        }));

        it('says how much XCHAIN is missing when the fee is not covered', async () => opened(async () => {
            const short = { status: NO_FUNDS, xchainFee: null, sourceFeeBalance: '0.25' };
            for(const feeMode of ['xchain', undefined]){
                const { ctx, runs } = makeCtx(coin, { xchain: short, native: { sourceFeeBalance: '0.25' } });
                const answer = await ctx.computePreflight({ ...ISSUE, feeMode });
                assert.deepStrictEqual([answer.valid, answer.status, answer.feeMode, answer.xchainFee, answer.feeTokenBalance, answer.feeAffordable],
                    [false, NO_FUNDS, 'xchain', '1.00000000', '0.25000000', false]);
                assert.strictEqual(answer.feeModeNeeded, feeMode ? undefined : true);
                assert.deepStrictEqual(runs.map((run) => run.probeFeeDestination), [null, FEE_DEST]);
            }
            const { ctx } = makeCtx(coin, { xchain: short, native: { status: 'invalid: other', xchainFee: null } });
            assert.strictEqual((await ctx.computePreflight({ ...ISSUE, feeMode: 'xchain' })).xchainFee, null, 'an unread fee stays unknown');
        }));

        it('lets the outputs of the transaction decide, also against a named mode', async () => opened(async () => {
            const paying = [{ address: FEE_DEST, value: '0.5' }], other = [{ address: 'elsewhere', value: '0.5' }, null];
            const { ctx, runs } = makeCtx(coin);
            const coinPaid = await ctx.computePreflight({ ...ISSUE, feeOutputs: paying, feeMode: 'xchain' });
            assert.deepStrictEqual([coinPaid.valid, coinPaid.feeMode], [true, 'native']);
            assert.deepStrictEqual(runs[0].feeOutputs, paying, 'the handler judges the real amount');
            for(const feeOutputs of [other, []]){
                const answer = await ctx.computePreflight({ ...ISSUE, feeOutputs, feeMode: 'native' });
                assert.deepStrictEqual([answer.valid, answer.feeMode, answer.xchainFee, answer.feeModeNeeded], [true, 'xchain', '1.00000000', undefined]);
            }
            assert.ok(runs.every((run) => !run.probeFeeDestination));
        }));

        it('sums a BATCH and a multi-leg AIRDROP', async () => opened(async () => {
            const batch = { xchainFee: null, batchFees: [{ xchainFee: '1' }, { xchainFees: ['0.5', '0.25'] }] };
            const one = makeCtx(coin, { xchain: batch });
            const answer = await one.ctx.computePreflight({ action: 'BATCH', params: '0|ISSUE|0|A;AIRDROP|0|B', source: 'payer', feeMode: 'xchain' });
            assert.deepStrictEqual([one.runs[0].batchFeeQuote, answer.valid, answer.xchainFee], [true, true, '1.75000000']);
            const two = makeCtx(coin, { xchain: { xchainFee: '0.5', nativeFeeLegs: ['1', '0.5'] } });
            assert.strictEqual((await two.ctx.computePreflight({ action: 'AIRDROP', params: '2|A', source: 'payer', feeMode: 'xchain' })).xchainFee, '1.50000000');
        }));

        it('keeps the coin default while XCHAIN does not exist on the chain', async () => opened(async () => {
            const { ctx, runs } = makeCtx(coin, { token: false });
            const answer = await ctx.computePreflight(ISSUE);
            assert.deepStrictEqual([answer.valid, answer.feeMode, answer.feeModeNeeded], [true, 'native', undefined]);
            assert.strictEqual(runs[0].probeFeeDestination, FEE_DEST);
        }));

        it('never serves one assumption the memoized answer of another', async () => opened(async () => {
            const { ctx, runs } = makeCtx(coin);
            const asks = [{}, { feeMode: 'xchain' }, { feeMode: 'native' }, { feeOutputs: [] }, { feeOutputs: [{ address: FEE_DEST, value: '1' }] },
                { feeOutputs: [{ address: FEE_DEST, value: '2' }] }];
            for(const ask of asks) assert.strictEqual((await ctx.computePreflight({ ...ISSUE, ...ask })).cached, undefined);
            assert.strictEqual(runs.length, asks.length);
            for(const ask of asks) assert.strictEqual((await ctx.computePreflight({ ...ISSUE, ...ask })).cached, true);
        }));

        it('sizes a BATCH refused as a whole, or in part, for a payer without XCHAIN', async () => opened(async () => {
            const params = '0|ISSUE|0|A;ISSUE|0|B', native = { xchainFee: null, batchFees: [{ xchainFee: '1' }, { xchainFee: '0.5' }] };
            const none = { status: 'invalid: GAS (insufficient)', xchainFee: null, sourceFeeBalance: '0' };
            for(const feeMode of [undefined, 'xchain']){
                const { ctx, runs } = makeCtx(coin, { xchain: none, native });
                const answer = await ctx.computePreflight({ action: 'BATCH', params, source: 'payer', feeMode });
                assert.deepStrictEqual([answer.valid, answer.status, answer.xchainFee, answer.feeAffordable, answer.feeModeNeeded],
                    [false, none.status, '1.50000000', false, feeMode ? undefined : true]);
                assert.deepStrictEqual(runs.map((run) => run.batchFeeQuote), [true, true]);
            }
            const part = { xchainFee: null, batchFees: [{ xchainFee: '1' }, { xchainFee: '0' }],
                subCommands: [{ action: 'ISSUE', status: 'valid' }, { action: 'ISSUE', status: NO_FUNDS }] };
            const answer = await makeCtx(coin, { xchain: part, native }).ctx.computePreflight({ action: 'BATCH', params, source: 'payer' });
            assert.deepStrictEqual([answer.valid, answer.xchainFee, answer.feeModeNeeded], [false, '1.50000000', true]);
        }));

        it('does not call the fee of a BATCH known when a guard hid part of it', async () => opened(async () => {
            const batch = (action) => ({ xchainFee: null, batchFees: [{ xchainFee: '1' }, { xchainFee: '0' }],
                subCommands: [{ action: 'ISSUE', status: 'valid' }, { action, status: null, refused: 'guard' }] });
            const ask = async (action) => await makeCtx(coin, { xchain: batch(action) }).ctx.computePreflight(
                { action: 'BATCH', params: '0|ISSUE|0|A;' + action + '|0|B', source: 'payer' });
            const [order, send] = [await ask('ORDER'), await ask('SEND')];
            assert.deepStrictEqual([order.valid, order.xchainFee, send.valid, send.xchainFee], [false, null, false, '1.00000000']);
        }));

        it('refuses a silent caller on a guarded token, in words no client reads as no objection', async () => opened(async () => {
            const guarded = { status: GUARD, xchainFee: null };
            const order = { action: 'ORDER', params: '0|LTC', source: 'payer' };
            const silent = await makeCtx(coin, { xchain: guarded }).ctx.computePreflight(order);
            assert.deepStrictEqual([silent.valid, silent.guardInert, silent.feeModeNeeded, silent.feeMode, silent.xchainFee],
                [false, false, true, 'xchain', null]);
            assert.ok(silent.guardInertReason, 'the guard is still named');
            assert.match(silent.status, /^invalid: FEE \(any XCHAIN fee is taken/);
            for(const ask of [{ ...order, feeMode: 'xchain' }, { ...order, feeMode: 'native' }, { action: 'SEND', params: '0|G|1|x', source: 'payer' }]){
                const named = await makeCtx(coin, { xchain: guarded, native: guarded }).ctx.computePreflight(ask);
                assert.deepStrictEqual([named.valid, named.guardInert, named.feeModeNeeded], [null, true, undefined], JSON.stringify(ask));
            }
        }));

        it('names the fee of a DEPLOY, an upload part and an EXECUTE it does not run', async () => opened(async () => {
            for(const [action, params] of [['DEPLOY', '4|hash|0|2|abcd'], ['DEPLOY', '0|code|1|'], ['EXECUTE', '0|7|run|']]){
                const { ctx, runs, priced } = makeCtx(coin);
                const silent = await ctx.computePreflight({ action, params, source: 'payer' });
                assert.deepStrictEqual([silent.supported, silent.valid, silent.denied, silent.feeModeNeeded, silent.feeMode, silent.xchainFee, silent.feeTick],
                    [true, false, undefined, true, 'xchain', '2.00000000', 'XCHAIN']);
                assert.match(silent.status, /^invalid: FEE \(2\.00000000 XCHAIN is taken/);
                assert.strictEqual(silent.error, silent.status);
                const named = await ctx.computePreflight({ action, params, source: 'payer', feeMode: 'native' });
                assert.deepStrictEqual([named.supported, named.valid, named.denied, named.feeMode, named.xchainFee, named.feeModeNeeded],
                    [false, null, true, 'native', '2.00000000', undefined]);
                assert.strictEqual(runs.length, 0, 'nothing is run');
                assert.ok(priced.every((args) => args[2] === HEIGHT + 1 && args[8] === true), 'priced for the next block, without the VM');
            }
        }));

        it('names only the bounds when a constructor decides the fee, and nothing when gas does', async () => opened(async () => {
            const ask = async (priced, action = 'DEPLOY') => {
                const { ctx } = makeCtx(coin);
                ctx.staticProtocolFee = async () => priced;
                return await ctx.computePreflight({ action, params: '0|code|9|', source: 'payer' });
            };
            const range = await ask({ xchainFee: '2', leastXchainFee: '2', constructorLimitXchainFee: '5' });
            assert.deepStrictEqual([range.xchainFee, range.leastXchainFee, range.constructorLimitXchainFee], [null, '2.00000000', '5.00000000']);
            assert.match(range.status, /at least 2\.00000000 XCHAIN is taken/);
            for(const priced of [null, { error: 'invalid: CODE_ENCODING (required)' }]){
                const metered = await ask(priced, 'EXECUTE');
                assert.deepStrictEqual([metered.valid, metered.xchainFee, metered.leastXchainFee], [false, null, undefined]);
                assert.match(metered.status, /^invalid: FEE \(an XCHAIN fee is taken/);
            }
        }));

        it('refuses a silent BATCH that holds a contract call, and leaves one without any fee alone', async () => opened(async () => {
            const ask = async (params, feeMode) => await makeCtx(coin).ctx.computePreflight({ action: 'BATCH', params, source: 'payer', feeMode });
            for(const params of ['0|EXECUTE|0|7|run;SEND|0|T|1|x', '0|SEND|0|T|1|x;DEPLOY|0|code|1', '0|XEXEC|0;ISSUE|0|A']){
                const silent = await ask(params);
                assert.deepStrictEqual([silent.valid, silent.denied, silent.feeModeNeeded, silent.xchainFee], [false, undefined, true, null], params);
                assert.ok(silent.deniedSubAction);
                assert.strictEqual((await ask(params, 'native')).denied, true);
            }
            const free = await ask('0|SEND|0|T|1|x;XEXEC|0');
            assert.deepStrictEqual([free.denied, free.valid, free.feeModeNeeded, free.feeMode], [true, null, undefined, undefined]);
        }));

        it('keeps the released denial below the notice, for XEXEC and where XCHAIN does not exist', async () => opened(async () => {
            const deploy = { action: 'DEPLOY', params: '4|hash|0|2|abcd', source: 'payer' };
            const seen = [];
            for(const opts of [{ tips: [QUIET[coin]] }, { token: false }])
                for(const ask of [{}, { feeMode: 'native' }, { feeOutputs: [] }])
                    seen.push(JSON.stringify(await makeCtx(coin, opts).ctx.computePreflight({ ...deploy, ...ask })));
            assert.deepStrictEqual([...new Set(seen)], [JSON.stringify({ supported: false, action: 'DEPLOY', coin, denied: true, valid: null,
                error: 'DEPLOY is not available on the public pre-flight endpoint (VM action; use the authenticated dry-run)' })]);
            const xexec = await makeCtx(coin).ctx.computePreflight({ action: 'XEXEC', params: '0|x', source: 'payer' });
            assert.deepStrictEqual([xexec.denied, xexec.valid, xexec.feeMode], [true, null, undefined]);
        }));

        it('answers silence by the new rule from an hour of blocks before the height, and says which block', async () => opened(async () => {
            const at = async (tip, ask, opts) => { const made = makeCtx(coin, { tips: [tip], ...opts });
                return { ...made, answer: await made.ctx.computePreflight({ ...ISSUE, ...ask }) }; };
            assert.strictEqual((await at(QUIET[coin], {})).answer.valid, true, 'the block before the notice');
            for(const tip of [QUIET[coin] + 1, HEIGHT - 1]){
                const { answer, runs } = await at(tip, {}, { xchain: { status: 'invalid: insufficient fee (native coin output required)' } });
                const told = 'invalid: FEE (from block ' + HEIGHT + ' 1.00000000 XCHAIN is taken from the balance unless the transaction pays the fee address in ' +
                    coin + "; ask again with feeMode 'native' and pay it in " + coin + ')';
                assert.deepStrictEqual([answer.valid, answer.status, answer.error, answer.feeModeNeeded, answer.feeMode, answer.xchainFee, answer.xchainFeeStartHeight],
                    [false, told, told, true, 'xchain', '1.00000000', HEIGHT]);
                assert.deepStrictEqual(runs.map((run) => run.probeFeeDestination), [FEE_DEST], 'read from a run that pays in coin');
            }
            const free = await at(HEIGHT - 1, {}, { native: { xchainFee: '0' } });
            assert.deepStrictEqual([free.answer.valid, free.answer.feeModeNeeded], [true, undefined]);
            const other = await at(HEIGHT - 1, {}, { native: { status: 'invalid: TICK (reserved)', xchainFee: null } });
            assert.deepStrictEqual([other.answer.status, other.answer.feeModeNeeded], ['invalid: TICK (reserved)', undefined]);
            assert.strictEqual((await at(HEIGHT - 1, {}, { token: false })).answer.valid, true, 'no XCHAIN on the chain');
        }));

        it('keeps a fee paid in coin valid through the notice, and never calls XCHAIN good too early', async () => opened(async () => {
            const early = { status: 'invalid: insufficient fee (native coin output required)', xchainFee: null };
            const ask = async (extra) => await makeCtx(coin, { tips: [HEIGHT - 1], xchain: early }).ctx.computePreflight({ ...ISSUE, ...extra });
            for(const extra of [{ feeMode: 'native' }, { feeOutputs: [{ address: FEE_DEST, value: '1' }] }])
                assert.deepStrictEqual([(await ask(extra)).valid, (await ask(extra)).feeMode], [true, 'native']);
            for(const extra of [{ feeMode: 'xchain' }, { feeOutputs: [] }]){
                const answer = await ask(extra);
                assert.deepStrictEqual([answer.valid, answer.status, answer.xchainFeeStartHeight, answer.feeModeNeeded], [false, early.status, HEIGHT, undefined]);
            }
            for(const feeMode of ['native', 'xchain']){
                const seen = [];
                for(const tip of [QUIET[coin], HEIGHT - 1]){
                    const { ctx, runs } = makeCtx(coin, { tips: [tip], xchain: early });
                    await ctx.computePreflight({ action: 'BATCH', params: '0|ISSUE|0|A;ISSUE|0|B', source: 'payer', feeMode });
                    seen.push(runs.map(({ blockIndex: _blockIndex, ...run }) => run));
                }
                assert.strictEqual(seen[0].length, 1);
                assert.deepStrictEqual(seen[1], seen[0], feeMode + ' runs as in the block before the notice');
            }
            const deploy = await makeCtx(coin, { tips: [HEIGHT - 1] }).ctx.computePreflight({ action: 'DEPLOY', params: '4|h|0|2|ab', source: 'payer' });
            assert.deepStrictEqual([deploy.valid, deploy.denied, deploy.xchainFee, deploy.xchainFeeStartHeight], [false, undefined, '2.00000000', HEIGHT]);
        }));

        describe('several fees and one fee output', function(){
            // One XCHAIN costs ten coins here, and the band accepts 95 percent of that
            const PRICES = { coinUsdPrice: '0.1', xchainUsdPrice: '1', oracleRound: 7 };
            const three = { xchainFee: null, batchFees: [{ xchainFee: '1' }, { xchainFee: '0' }, { xchainFee: '1' }],
                subCommands: [{ position: 0, action: 'ISSUE', status: 'valid' }, { position: 1, action: 'SEND', status: 'valid' }, { position: 2, action: 'ISSUE', status: 'valid' }] };
            const params = '0|ISSUE|0|A;SEND|0|T|1|x;ISSUE|0|B';
            async function ask(value, native, action = 'BATCH', wire = params){
                const { ctx } = makeCtx(coin, { native });
                let reads = 0;
                ctx.util.getFeeOraclePrices = async () => { reads++; return PRICES; };
                const answer = await ctx.computePreflight({ action, params: wire, source: 'payer', feeOutputs: [{ address: FEE_DEST, value }] });
                return { answer, reads, rows: (answer.subCommands || []).map((row) => [row.status, row.refused]) };
            }

            it('judges every command of a BATCH against what the earlier ones left', async () => opened(async () => {
                const whole = await ask('20', three);
                assert.deepStrictEqual(whole.rows, [['valid', undefined], ['valid', undefined], ['valid', undefined]]);
                assert.deepStrictEqual([whole.answer.valid, whole.answer.feeMode, whole.answer.xchainFee, whole.reads], [true, 'native', '2.00000000', 1]);
                assert.deepStrictEqual((await ask('19.5', three)).rows, whole.rows, 'the band is the chain\'s');
                const half = await ask('10', three);
                assert.deepStrictEqual([half.answer.valid, half.answer.xchainFee], [true, '2.00000000'], 'a BATCH stays valid as on chain');
                assert.deepStrictEqual(half.rows, [['valid', undefined], ['valid', undefined], ['invalid: fee output has zero value', undefined]]);
                const most = await ask('19', three);
                assert.match(most.rows[2][0], /^invalid: insufficient native coin fee \(paid: 9\.0+, expected: 10\.0+, min: 9\.5/);
            }));

            it('calls nothing valid behind a refused or an unread command', async () => opened(async () => {
                const later = { ...three, subCommands: [three.subCommands[0], { position: 1, action: 'ISSUE', status: 'valid' }, three.subCommands[2]],
                    batchFees: [{ xchainFee: '1' }, { xchainFee: '1' }, { xchainFee: '0' }] };
                const refused = await ask('10', later);
                assert.deepStrictEqual(refused.rows.map(([status]) => status), ['valid', 'invalid: fee output has zero value', null]);
                assert.match(refused.rows[2][1], /^not judged/);
                const unread = { ...three, subCommands: [{ position: 0, action: 'ORDER', status: null, refused: 'guard' }, three.subCommands[1], three.subCommands[2]],
                    batchFees: [{ xchainFee: '0' }, { xchainFee: '0' }, { xchainFee: '1' }] };
                const seen = await ask('10', unread);
                assert.deepStrictEqual([seen.rows.map(([status]) => status), seen.answer.xchainFee], [[null, null, null], null]);
            }));

            it('leaves a BATCH with one fee and a refused BATCH as the run judged them', async () => opened(async () => {
                const one = { ...three, batchFees: [{ xchainFee: '1' }, { xchainFee: '0' }, { xchainFee: '0' }] };
                const single = await ask('10', one);
                assert.deepStrictEqual([single.rows.map(([status]) => status), single.answer.xchainFee, single.reads], [['valid', 'valid', 'valid'], '1.00000000', 0]);
                const bad = await ask('10', { status: 'invalid: COMMAND (limit)', xchainFee: null, subCommands: null, batchFees: null });
                assert.deepStrictEqual([bad.answer.status, bad.reads], ['invalid: COMMAND (limit)', 0]);
                assert.strictEqual((await ask('10', { ...three, batchFees: [{ xchainFee: '1' }] })).answer.noVerdict, true, 'a trace that does not fit');
            }));

            it('judges the legs of an AIRDROP the same way', async () => opened(async () => {
                const legs = { xchainFee: '1', nativeFeeLegs: ['1.00000000', '1.00000000'] };
                const whole = await ask('20', legs, 'AIRDROP', '2|A');
                assert.deepStrictEqual([whole.answer.valid, whole.answer.xchainFee], [true, '2.00000000']);
                const half = await ask('10', legs, 'AIRDROP', '2|A');
                assert.deepStrictEqual([half.answer.valid, half.answer.status, half.answer.xchainFee], [false, 'invalid: fee output has zero value', '2.00000000']);
            }));
        });

        it('gives no verdict when the lane opens under a waiting run', async () => {
            await opened(async () => {
                const { ctx } = makeCtx(coin, { tips: [HEIGHT - 1], runTip: HEIGHT });
                const answer = await ctx.computePreflight(ISSUE);
                assert.deepStrictEqual([answer.valid, answer.noVerdict, answer.retryable], [null, true, true]);
                assert.strictEqual(ctx._preflightMemo.size, 0);
                // A named mode means the same on both sides
                const named = await makeCtx(coin, { tips: [HEIGHT - 1], runTip: HEIGHT }).ctx.computePreflight({ ...ISSUE, feeMode: 'xchain' });
                assert.strictEqual(named.valid, true);
            });
            await opened(async () => {
                const { ctx } = makeCtx(coin, { tips: [HEIGHT + 4], runTip: HEIGHT + 5, token: (at) => at > HEIGHT + 4 });
                assert.strictEqual((await ctx.computePreflight(ISSUE)).noVerdict, true, 'the first XCHAIN arrived');
            });
        });
    });
}

describe('the list of actions that can cost a protocol fee @regression', function(){
    it('is every handler that computes one', function(){
        const { FEE_ACTIONS } = require('../../../src/actions/actions_class/preflight_fee_lane.js');
        const root = path.join(__dirname, '../../../src/actions');
        const charges = (dir) => fs.readdirSync(dir, { withFileTypes: true }).some((entry) => entry.isDirectory()
            ? charges(path.join(dir, entry.name))
            : /\bcreateFeesObject\s*\(/.test(fs.readFileSync(path.join(dir, entry.name), 'utf8')));
        const found = fs.readdirSync(root, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && charges(path.join(root, entry.name))).map((entry) => entry.name.toUpperCase());
        assert.deepStrictEqual(found.sort(), [...FEE_ACTIONS].sort());
    });
});

describe('public pre-flight outside the XCHAIN fee lane @regression @tier1', function(){
    // Everything the answer and the engine see, for each way of asking
    async function record(coin, height, ask){
        return withXchainFeeHeight(height, async () => {
            const { ctx, runs, tokenReads } = makeCtx(coin);
            const answer = await ctx.computePreflight({ ...ISSUE, ...ask });
            return { answer: JSON.stringify(answer), probe: runs.map((run) => run.probeFeeDestination), outputs: runs.map((run) => run.feeOutputs),
                keys: Object.keys(answer), tokenReads };
        });
    }
    const KEYS = ['supported', 'action', 'coin', 'valid', 'status', 'error', 'guardInert', 'guardInertReason', 'feeExempt', 'xchainFee',
        'feeMode', 'feeTick', 'feeTokenBalance', 'feeAffordable', 'blockIndex', 'blockTime'];

    it('ignores outputs and silence below the height, with the released fields only', async () => {
        for(const coin of ['LTC', 'DOGE']) for(const ask of [{}, { feeOutputs: [] }, { feeOutputs: 'nonsense' }]){
            const seen = await record(coin, NEVER, ask);
            assert.deepStrictEqual(seen.keys, KEYS);
            assert.deepStrictEqual([seen.probe, seen.outputs, seen.tokenReads], [[FEE_DEST], [undefined], []]);
            assert.strictEqual(JSON.parse(seen.answer).valid, true);
        }
    });

    it('changes nothing before the notice, however the caller asks', async () => {
        const paying = { feeOutputs: [{ address: FEE_DEST, value: '1' }] };
        for(const coin of ['LTC', 'DOGE']) for(const ask of [{}, { feeMode: 'xchain' }, { feeMode: 'native' }, { feeOutputs: [] }, paying])
            assert.deepStrictEqual(await record(coin, HEIGHT + HEIGHT - QUIET[coin], ask), await record(coin, NEVER, ask));
    });

    it('answers on BTC the same on both sides of the height', async () => {
        for(const ask of [{}, { feeMode: 'native' }, { feeMode: 'xchain' }, { feeOutputs: [{ address: FEE_DEST, value: '1' }] }])
            assert.deepStrictEqual(await record('BTC', HEIGHT, ask), await record('BTC', NEVER, ask));
        assert.deepStrictEqual((await record('BTC', HEIGHT, {})).keys, KEYS);
    });
});
