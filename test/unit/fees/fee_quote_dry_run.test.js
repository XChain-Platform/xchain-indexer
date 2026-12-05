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

// Utility loads coin config in its constructor from these env vars.
process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const Utility = require('../../../src/utility.js');
const Actions = require('../../../src/actions/index.js');
const { makeIndexerDb } = require('./fee_quote_dry_run.test/helpers/indexer_db.js');

const FEE_DEST = 'feeDestinationAddr111111111111111';

// Build a minimal Actions-like context exposing the real dryRunAction /
// computeFeeQuoteDryRun prototype methods plus stubbed dependencies. processTransaction is
// stubbed so the test never touches a real DB or handler chain; the transaction-mutex calls
// (beginTransaction / rollbackTransaction) and the fee-row read are recorded IN ORDER so we
// can assert the dry-run opens exactly one transaction, reads the staged fee inside it, and
// always rolls back.
function makeCtx({ status = 'valid', actionIndex = 55, feeAmount = '1.00000000',
                   processThrows = false, processHangs = false, prices = {},
                   addressId = 7, tickId = 3, addressBalances = { 3: '19898' },
                   balanceThrows = false, guardGas = null, guardGasSource = null,
                   settledGasFee } = {}){
    let calls = { order: [], begin: 0, rollback: 0, processed: null, createdAddresses: 0 };
    let util  = new Utility();
    util.config['COIN']                         = 'BTC';
    util.config['ADDRESS']                      = Object.assign({}, util.config['ADDRESS'] || {}, { FEE_DESTINATION: FEE_DEST });
    util.config['FEE_TOLERANCE_MIN']            = '0.95';
    util.config['FEE_TOLERANCE_MAX']            = '1.10';
    util.config['ORACLE_MAX_PRICE_AGE_SECONDS'] = 1800;
    let opts = { feeAmount, prices, addressId, tickId, addressBalances, balanceThrows };
    let ctx = {
        util,
        config: util.config,
        _calls: calls,
        indexerDb: makeIndexerDb(opts, calls),
        // Stubbed handler run: records the synthetic tx and stamps STATUS like a real handler.
        processTransaction: async (tx) => {
            calls.processed = tx;
            calls.blockIndexSeen = ctx.indexerDb.blockIndex;
            calls.order.push('process');
            ctx.util.resetGuardGasTotals();
            if(processThrows) throw new Error('boom');
            if(processHangs) return new Promise(() => {});   // never resolves: the watchdog must fire
            if(guardGas !== null)
                ctx.util.billGuardGas([], 'GAS', guardGas,
                    guardGasSource === null ? tx.source : guardGasSource, { DRY_RUN: true });
            let result = { STATUS: status, ACTION: tx.data.split('|')[0], ACTION_INDEX: actionIndex, SOURCE: tx.source };
            if(settledGasFee !== undefined) result['PROBE_SETTLED_GAS_FEE'] = settledGasFee;
            return result;
        },
        dryRunAction:         Actions.prototype.dryRunAction,
        priceFeeQuote:        Actions.prototype.priceFeeQuote,
        computeFeeQuoteDryRun: Actions.prototype.computeFeeQuoteDryRun
    };
    ctx.config['BLOCK_PROCESS_TIMEOUT'] = 300000;
    return { ctx, calls };
}

const BTC_PRICES = { 'XCHAIN/USD': '1.00000000', 'BTC/USD': '50000.00000000' };

describe('_dryRunAction (shared dry-run engine)', () => {

    it('valid action: one balanced transaction, fee row read INSIDE it, handler fee extracted', async () => {
        let { ctx, calls } = makeCtx({ status: 'valid' });
        let r = await ctx.dryRunAction.call(ctx, { action: 'ISSUE', params: ['0', 'NEWTOK', '1000'], source: 'src1', timeoutMs: 300000 });
        assert.strictEqual(r.status, 'valid');
        assert.strictEqual(r.error, null);
        assert.strictEqual(r.xchainFee, '1.00000000', 'handler-staged fee extracted');
        assert.strictEqual(calls.begin, 1, 'one transaction opened');
        assert.strictEqual(calls.rollback, 1, 'one rollback (never persists)');
        assert.deepStrictEqual(calls.order, ['begin', 'process', 'getFeeRecord:55', 'rollback'],
            'fee row read after the handler, before rollback');
        assert.strictEqual(calls.processed.data, 'ISSUE|0|NEWTOK|1000', 'action string reassembled');
        assert.strictEqual(calls.processed.fee, 0, 'synthetic fee matches the decoder input');
        assert.ok(String(calls.processed.tx_hash).startsWith('DRYRUN-'), 'tx_hash marked DRYRUN');
        assert.strictEqual(calls.processed.dry_run, true, 'every synthetic run carries the disclosure marker');
        assert.strictEqual(calls.processed.block_index, 100, 'synthetic tx anchored at tip');
        // Height-gated db reads see the synthetic height, and the boot-time null comes back
        assert.strictEqual(calls.blockIndexSeen, 100, 'the handler runs with indexerDb.blockIndex at the synthetic height');
        assert.strictEqual(calls.blockIndexAtRollback, null, 'the previous height is restored before the rollback releases the lock');
        assert.strictEqual(ctx.indexerDb.blockIndex, null, 'the previous height survives the run');
        // A caller-supplied literal wire replaces the reassembled string (BATCH reads TX_DATA)
        await ctx.dryRunAction.call(ctx, { action: 'BATCH', params: ['0', 'SEND'], rawData: 'BATCH| 0|SEND',
                                           source: 'src1', timeoutMs: 300000 });
        assert.strictEqual(calls.processed.data, 'BATCH| 0|SEND', 'literal wire dry-run as given');
    });

    it('injects an oversized probe fee output when none supplied and a destination is given', async () => {
        let { ctx, calls } = makeCtx({});
        await ctx.dryRunAction.call(ctx, { action: 'SEND', params: ['0', 'T', '1', 'd'], source: 's', probeFeeDestination: FEE_DEST, timeoutMs: 300000 });
        assert.strictEqual(calls.processed.tx_outputs.length, 1);
        assert.strictEqual(calls.processed.tx_outputs[0].address, FEE_DEST);
        assert.ok(Number(calls.processed.tx_outputs[0].value) >= 21000000, 'probe exceeds any band');
    });

    it('caller-supplied feeOutputs pass through untouched (no probe injection)', async () => {
        let { ctx, calls } = makeCtx({});
        let outs = [{ address: 'someAddr', value: '0.00001900' }];
        await ctx.dryRunAction.call(ctx, { action: 'SEND', params: ['0', 'T', '1', 'd'], source: 's', feeOutputs: outs, probeFeeDestination: FEE_DEST, timeoutMs: 300000 });
        assert.deepStrictEqual(calls.processed.tx_outputs, outs);
    });

    it('marks a probe run so output-matching fee checks know there is no transaction', async () => {
        // The oracle usage fee is checked by matching an OUTPUT, exactly like the
        // native fee - but it cannot be served by the probe output above, because
        // ORACLE_ADDRESS may be a ^id the handler only resolves later. So the run is
        // MARKED instead, and dispenser.js checks the knowable half only. Without this,
        // every Mode B dispenser quotes `invalid: ORACLE_ADDRESS (missing oracle fee
        // output)` - a refusal whose remedy is the amount the refused quote computes.
        let { ctx, calls } = makeCtx({});
        await ctx.dryRunAction.call(ctx, { action: 'DISPENSER', params: ['0'], source: 's',
            probeFeeDestination: FEE_DEST, feeProbe: true, timeoutMs: 300000 });
        assert.strictEqual(calls.processed.fee_probe, true);
        assert.strictEqual(calls.processed.dry_run, true);
    });
});

describe('_dryRunAction (shared dry-run engine)', () => {

    it('a run that was NOT asked to probe is not marked (feequotedryrun keeps real behaviour)', async () => {
        // The raw regtest RPC exists to reproduce what a real broadcast would do with the
        // outputs it was handed, so it must keep failing on a missing oracle fee output.
        let { ctx, calls } = makeCtx({});
        await ctx.dryRunAction.call(ctx, { action: 'DISPENSER', params: ['0'], source: 's',
            feeOutputs: [], timeoutMs: 300000 });
        assert.strictEqual(calls.processed.fee_probe, false);
        assert.strictEqual(calls.processed.dry_run, true);
    });

    it('both public read-only surfaces ask for the probe marker', () => {
        // In xchain fee mode computePreflight passes NO probe output at all, so the marker
        // is the only thing standing between a Mode B dispenser and a false refusal there.
        // Source-shape pin: these two call sites are the whole wiring.
        const fs   = require('fs');
        const path = require('path');
        const src  = fs.readFileSync(path.resolve(__dirname, '../../../src/actions/actions_class/quote_surfaces.js'), 'utf8');
        const callSites = {
            feequote: "label: (exact === true ? 'feequoteexact ' : 'feequote ') + action",
            preflight: "label: 'preflight ' + action"
        };
        for (const [label, callSite] of Object.entries(callSites)) {
            const at = src.indexOf(callSite);
            assert.ok(at > 0, `the ${label} dry-run call site must exist`);
            assert.ok(/feeProbe:\s*true/.test(src.slice(at - 400, at + 400)),
                `the ${label} dry-run must set feeProbe`);
        }
    });

    it('no probe destination and no outputs: synthetic tx carries an empty output set', async () => {
        let { ctx, calls } = makeCtx({});
        await ctx.dryRunAction.call(ctx, { action: 'SEND', params: ['0', 'T', '1', 'd'], source: 's', timeoutMs: 300000 });
        assert.deepStrictEqual(calls.processed.tx_outputs, []);
    });

    it('class-B invalid: handler reason in status, fee null when no row was staged', async () => {
        let { ctx, calls } = makeCtx({ status: 'invalid: insufficient funds', feeAmount: null });
        let r = await ctx.dryRunAction.call(ctx, { action: 'SEND', params: ['0', 'TOK', '999', 'dest'], source: 'src1', timeoutMs: 300000 });
        assert.strictEqual(r.status, 'invalid: insufficient funds');
        assert.strictEqual(r.xchainFee, null, 'fee unknowable for a rejected action');
        assert.strictEqual(calls.rollback, 1, 'invalid action still rolls back');
    });

    it('valid zero-fee action (no fee row): xchainFee is "0"', async () => {
        let { ctx } = makeCtx({ status: 'valid', feeAmount: null });
        let r = await ctx.dryRunAction.call(ctx, { action: 'MINT', params: ['0', 'TOK'], source: 'src1', timeoutMs: 300000 });
        assert.strictEqual(r.xchainFee, '0');
        let charged = makeCtx({ status: 'valid', feeAmount: null, settledGasFee: '0.50000000' });
        r = await charged.ctx.dryRunAction.call(charged.ctx, { action: 'EXECUTE', params: ['0'], source: 'src1', timeoutMs: 300000 });
        assert.strictEqual(r.xchainFee, '0.50000000', 'settled VM debit overrides the absent fee row');
        let unknown = makeCtx({ status: 'valid', feeAmount: null });
        r = await unknown.ctx.dryRunAction.call(unknown.ctx, { action: 'EXECUTE', params: ['0'], source: 'src1', timeoutMs: 300000 });
        assert.strictEqual(r.xchainFee, null, 'a VM run with no settled figure cannot report free');
    });

    it('reports billed guard gas separately without changing xchainFee', async () => {
        let { ctx } = makeCtx({ status: 'valid', feeAmount: null, guardGas: '0.12500000' });
        let r = await ctx.dryRunAction.call(ctx,
            { action: 'SEND', params: ['0'], source: 'src1', timeoutMs: 300000 });
        assert.strictEqual(r.xchainFee, '0');
        assert.strictEqual(r.guardGasFee, '0.125');
        let rpc = await ctx.computeFeeQuoteDryRun.call(ctx,
            { action: 'SEND', params: ['0'], source: 'src1' });
        assert.strictEqual(rpc.guardGasFee, '0.12500000');
    });

    it('returns zero for no guard and excludes gas billed to another source', async () => {
        let plain = makeCtx({ status: 'valid', feeAmount: null });
        let plainRun = await plain.ctx.dryRunAction.call(plain.ctx,
            { action: 'SEND', params: ['0'], source: 'src1', timeoutMs: 300000 });
        assert.strictEqual(plainRun.guardGasFee, '0');

        let nested = makeCtx({ status: 'valid', feeAmount: null,
            guardGas: '0.25000000', guardGasSource: 'another-source' });
        let nestedRun = await nested.ctx.dryRunAction.call(nested.ctx,
            { action: 'SEND', params: ['0'], source: 'src1', timeoutMs: 300000 });
        assert.strictEqual(nestedRun.guardGasFee, '0');
    });

    it('withholds guard gas when the action verdict is not valid', async () => {
        let { ctx } = makeCtx({ status: 'invalid: refused', feeAmount: null, guardGas: '0.12500000' });
        let r = await ctx.dryRunAction.call(ctx,
            { action: 'SEND', params: ['0'], source: 'src1', timeoutMs: 300000 });
        assert.strictEqual(r.guardGasFee, null);
    });

    it('fresh (never-indexed) source is dry-run normally: dense in-txn ids roll back cleanly', async () => {
        // No getAddressId gate exists any more; the engine must not require one.
        let { ctx, calls } = makeCtx({ status: 'invalid: insufficient funds', feeAmount: null });
        let r = await ctx.dryRunAction.call(ctx, { action: 'SEND', params: ['0', 'T', '1', 'd'], source: 'neverSeenAddr', timeoutMs: 300000 });
        assert.strictEqual(calls.begin, 1, 'transaction opened for a fresh source');
        assert.strictEqual(r.status, 'invalid: insufficient funds', 'handler judged it');
    });
});

describe('_dryRunAction (shared dry-run engine)', () => {

    it('bounds a hung handler with the caller timeout and releases the lock', async () => {
        let { ctx, calls } = makeCtx({ processHangs: true });
        ctx.dryRunVm = { shutdown: async () => { calls.order.push('shutdown:dryRunVm'); } };
        let r = await ctx.dryRunAction.call(ctx, { action: 'ISSUE', params: ['0', 'NEWTOK'], source: 'src1', timeoutMs: 50, label: 'feequote ISSUE' });
        assert.ok(/timeout|exceeded/i.test(r.error), 'error reports the watchdog timeout: ' + r.error);
        assert.strictEqual(r.status, null);
        assert.strictEqual(calls.begin, 1);
        assert.strictEqual(calls.rollback, 1, 'lock released via rollback once the watchdog fires (no indefinite wedge)');
        assert.ok(calls.order.indexOf('shutdown:dryRunVm') < calls.order.indexOf('rollback'),
            'the abandoned VM worker is killed before rollback releases the transaction lock');
        assert.strictEqual(ctx.dryRunVm, null, 'the next dry-run cannot reuse the killed worker');
    });

    it('handler throws: rollback still runs in finally (no lock leak)', async () => {
        let { ctx, calls } = makeCtx({ processThrows: true });
        ctx.indexerDb.blockIndex = 105;   // left stale by an abandoned block
        let r = await ctx.dryRunAction.call(ctx, { action: 'EXECUTE', params: ['0', 'c'], source: 'src1', timeoutMs: 300000 });
        assert.ok(/handler threw/.test(r.error), 'error reports the throw');
        assert.strictEqual(calls.begin, 1, 'transaction was opened');
        assert.strictEqual(calls.rollback, 1, 'rollback runs in finally even on throw');
        assert.strictEqual(calls.blockIndexSeen, 100, 'a stale height is replaced by the synthetic one for the run');
        assert.strictEqual(calls.blockIndexAtRollback, 105, 'the stale height is restored before the rollback, even on throw');
        assert.strictEqual(ctx.indexerDb.blockIndex, 105);
    });

    it('fee read-back failure never turns a partial valid status into a zero fee', async () => {
        let { ctx, calls } = makeCtx({ status: 'valid' });
        ctx.indexerDb.getFeeRecord = async (actionIndex) => {
            calls.order.push('getFeeRecord:' + actionIndex);
            throw new Error('fee read exploded');
        };
        let r = await ctx.dryRunAction.call(ctx, {
            action: 'ISSUE', params: ['0', 'NEWTOK'], source: 'src1', timeoutMs: 300000
        });
        assert.strictEqual(r.status, 'valid', 'the partial field remains visible for diagnostics');
        assert.match(r.error, /handler threw: fee read exploded/);
        assert.strictEqual(r.xchainFee, null, 'an incomplete read-back cannot claim the action is free');
        assert.strictEqual(calls.rollback, 1, 'the failed read-back still releases the transaction');

        ctx.priceFeeQuote = async () => { throw new Error('an incomplete run must not be priced'); };
        const raw = await ctx.computeFeeQuoteDryRun.call(ctx, {
            action: 'ISSUE', params: ['0', 'NEWTOK'], source: 'src1'
        });
        assert.strictEqual(raw.valid, null, 'the raw surface must not turn the partial status into true');
        assert.strictEqual(raw.noVerdict, true);
        assert.strictEqual(raw.retryable, true);
        assert.strictEqual(raw.status, null);
        assert.match(raw.error, /fee read exploded/);
        assert.strictEqual(raw.xchainFee, null);
    });
});

describe('_dryRunAction (shared dry-run engine)', () => {

    // The fee-token balance the pre-flight needs to tell a payer WHY an XCHAIN-settled
    // fee would fail. Read inside the same transaction as the handler, and read-only.
    describe('payer fee-token balance (feeBalanceTick)', () => {

        it('reads the balance inside the transaction, BEFORE the handler runs', async () => {
            let { ctx, calls } = makeCtx({ status: 'valid' });
            let r = await ctx.dryRunAction.call(ctx, { action: 'ISSUE', params: ['0', 'NEWTOK'], source: 'payer',
                                                        feeBalanceTick: 'XCHAIN', timeoutMs: 300000 });
            assert.strictEqual(r.sourceFeeBalance, '19898');
            assert.deepStrictEqual(calls.order,
                ['begin', 'getAddressId:payer', 'getTickerId:XCHAIN', 'getAddressBalances:7',
                 'process', 'getFeeRecord:55', 'rollback'],
                'pre-action snapshot, inside the one transaction, rolled back with it');
            assert.strictEqual(calls.createdAddresses, 0, 'the balance read must never WRITE an address row');
        });

        it('an address the ledger has never seen holds zero (no id, no balance query)', async () => {
            let { ctx, calls } = makeCtx({ status: 'valid', addressId: null });
            let r = await ctx.dryRunAction.call(ctx, { action: 'ISSUE', params: ['0', 'NEWTOK'], source: 'freshAddr',
                                                        feeBalanceTick: 'XCHAIN', timeoutMs: 300000 });
            assert.strictEqual(r.sourceFeeBalance, '0');
            assert.ok(calls.order.indexOf('getAddressBalances:7') === -1, 'nothing to look up');
            assert.strictEqual(calls.createdAddresses, 0);
        });

        it('an indexed address with no XCHAIN row reports 0, not null', async () => {
            let { ctx } = makeCtx({ status: 'valid', addressBalances: { 9: '5' } });
            let r = await ctx.dryRunAction.call(ctx, { action: 'ISSUE', params: ['0', 'NEWTOK'], source: 'payer',
                                                        feeBalanceTick: 'XCHAIN', timeoutMs: 300000 });
            assert.strictEqual(r.sourceFeeBalance, '0');
        });

        it('an unknown fee tick is null (unknown), never a fabricated zero', async () => {
            let { ctx } = makeCtx({ status: 'valid', tickId: null });
            let r = await ctx.dryRunAction.call(ctx, { action: 'ISSUE', params: ['0', 'NEWTOK'], source: 'payer',
                                                        feeBalanceTick: 'NOSUCH', timeoutMs: 300000 });
            assert.strictEqual(r.sourceFeeBalance, null);
        });

        it('is skipped entirely when the caller does not ask for it', async () => {
            let { ctx, calls } = makeCtx({ status: 'valid' });
            let r = await ctx.dryRunAction.call(ctx, { action: 'ISSUE', params: ['0', 'NEWTOK'], source: 'payer', timeoutMs: 300000 });
            assert.strictEqual(r.sourceFeeBalance, null);
            assert.deepStrictEqual(calls.order, ['begin', 'process', 'getFeeRecord:55', 'rollback'],
                'no extra reads on the fee-quote path');
        });

        it('a failing balance read degrades to null and leaves the verdict untouched', async () => {
            let { ctx, calls } = makeCtx({ status: 'valid', balanceThrows: true });
            let r = await ctx.dryRunAction.call(ctx, { action: 'ISSUE', params: ['0', 'NEWTOK'], source: 'payer',
                                                        feeBalanceTick: 'XCHAIN', timeoutMs: 300000 });
            assert.strictEqual(r.sourceFeeBalance, null, 'advisory field degrades');
            assert.strictEqual(r.status, 'valid', 'the handler verdict still stands');
            assert.strictEqual(r.xchainFee, '1.00000000');
            assert.strictEqual(calls.rollback, 1);
        });
    });
});

describe('computeFeeQuoteDryRun (raw regtest surface)', () => {

    it('returns folded leg and sub-command disclosures from the raw run', async () => {
        let { ctx } = makeCtx({ status: 'valid', feeAmount: null });
        const legs = [{ tick: 'TEST', amount: '1', destination: 'd1', status: 'invalid: first' },
                      { tick: 'TEST', amount: '1', destination: 'd2', status: 'valid' }];
        const subCommands = [{ position: 0, action: 'SEND', status: 'invalid: first', refused: null }];
        ctx.dryRunAction = async () => ({
            blockIndex: 100, blockTime: 1000, status: 'invalid: first', error: null,
            xchainFee: null, legs, subCommands,
        });
        const result = await ctx.computeFeeQuoteDryRun.call(ctx,
            { action: 'SEND', params: ['1'], source: 'src1' });
        assert.strictEqual(result.valid, false);
        assert.deepStrictEqual(result.legs, legs);
        assert.deepStrictEqual(result.subCommands, subCommands);
    });

    it('valid run with prices: handler verdict + best-effort native sizing merged', async () => {
        let { ctx, calls } = makeCtx({ status: 'valid', prices: BTC_PRICES });
        let r = await ctx.computeFeeQuoteDryRun.call(ctx, { action: 'ISSUE', params: ['0', 'NEWTOK', '1000'], source: 'src1' });
        assert.strictEqual(r.dryRun, true);
        assert.strictEqual(r.valid, true);
        assert.strictEqual(r.status, 'valid');
        assert.strictEqual(r.error, null);
        assert.strictEqual(r.xchainFee, '1.00000000');
        assert.strictEqual(r.feeSupported, true);
        assert.strictEqual(r.requiredFeeNative, '0.00002000');
        assert.strictEqual(r.requiredFeeSats, 2000);
        assert.deepStrictEqual(calls.processed.tx_outputs, [], 'raw surface never injects a probe output');
        // Shares the public surfaces' normalization: an alias is echoed as the action it dispatches
        ctx.actionAliases = { TRANSFER: 'SEND' };
        let aliased = await ctx.computeFeeQuoteDryRun.call(ctx, { action: ' transfer ', params: ['0', 'T', '1', 'd'], source: 'src1' });
        assert.strictEqual(aliased.action, 'SEND');
        assert.strictEqual(calls.processed.data, 'SEND|0|T|1|d');
        // A BATCH keeps the caller's literal wire, as a real broadcast would carry it
        await ctx.computeFeeQuoteDryRun.call(ctx, { action: 'BATCH', params: ' 0|SEND|0|T|1|d', source: 'src1' });
        assert.strictEqual(calls.processed.data, 'BATCH| 0|SEND|0|T|1|d');
    });

    it('valid run without prices: verdict stands, sizing degrades to feeSupported:false + feeError', async () => {
        let { ctx } = makeCtx({ status: 'valid', prices: {} });
        let r = await ctx.computeFeeQuoteDryRun.call(ctx, { action: 'ISSUE', params: ['0', 'NEWTOK'], source: 'src1' });
        assert.strictEqual(r.valid, true, 'pricing failure must not overwrite the handler verdict');
        assert.strictEqual(r.feeSupported, false);
        assert.ok(/missing or stale/.test(r.feeError), r.feeError);
        assert.strictEqual(r.requiredFeeNative, null);
    });

    it('class-B invalid: verdict + verbatim reason', async () => {
        let { ctx } = makeCtx({ status: 'invalid: TICK (unknown)', feeAmount: null, prices: BTC_PRICES });
        let r = await ctx.computeFeeQuoteDryRun.call(ctx, { action: 'SEND', params: ['0', 'NOPE', '1', 'd'], source: 'src1' });
        assert.strictEqual(r.valid, false);
        assert.strictEqual(r.error, 'invalid: TICK (unknown)');
        assert.strictEqual(r.feeSupported, false);
    });

    it('uses the full block watchdog as its timeout bound', async () => {
        let { ctx, calls } = makeCtx({ processHangs: true, prices: BTC_PRICES });
        ctx.config['BLOCK_PROCESS_TIMEOUT'] = 50;   // tiny so the watchdog fires fast
        let r = await ctx.computeFeeQuoteDryRun.call(ctx, { action: 'ISSUE', params: ['0', 'X'], source: 'src1' });
        assert.strictEqual(r.valid, null, 'a timed-out run produced no chain verdict');
        assert.strictEqual(r.noVerdict, true);
        assert.strictEqual(r.retryable, true);
        assert.ok(/timeout|exceeded/i.test(r.error), r.error);
        assert.strictEqual(calls.rollback, 1);
    });
});
