/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 *
 * XChain Indexer - Actions class: the dry-run engine and the public read-only quote surfaces
 *
 * dryRunAction, staticFeeQuote, computeFeeQuote, computeFeeQuoteExact,
 * batchProbeForbiddenSubAction and
 * computePreflight, mixed into Actions.prototype by actions/index.js through
 * quoteSurfaceMethods. The fee-quote policy they apply (the deny, static and exempt sets and
 * the classifiers over them) stays in actions/index.js, where sibling guards read it, and
 * reaches these functions as the `policy` argument.
 *
 ********************************************************************/

// Pure parts of the dry-run engine and both public read-only surfaces, given the instance explicitly.
const dryRunSupport = require('./dry_run_support.js');
const quoteAnswers  = require('./quote_answers.js');
const dryRunVm      = require('./dry_run_vm.js');
const { isUsableFeeDestination, usableFeeDestination } = require('../../config/fee_destination.js');
const { executeNativeMeteredGasActive, contractGasCeilingAt } =
    require('../execute/native_metered_gas.js');
const { contractLoadBudgetActive } = require('../contract_load_budget.js');
const { syntheticDryRunTx, sourceFeeBalanceOrNull, quietAbandonedRun, readDryRunVerdict, dryRunOutcome } = dryRunSupport;
const { launchGateAdmits, rollbackPreservingError, NOT_ADMITTED_BEFORE_LAUNCH } = dryRunSupport;
const { normalizeQuoteRequest, nonCanonicalActionAnswer, rawRequestWire, feeQuoteBase, exemptFeeQuote, feeQuoteLockBusy, feeQuoteNoVerdict, isIncompleteDryRun, dryRunVerdictQuote } = quoteAnswers;
const { malformedActionAnswer } = quoteAnswers;
const { preflightGateAnswer, preflightLockBusy, preflightNoVerdict, preflightResult } = quoteAnswers;
const { preflightFeeLane, runPreflightLane, applyUnstatedFee, nameDeniedFee } = require('./preflight_fee_lane.js');

const contractCoinFee = require('../../consensus/contract_coin_fee.js');

const EXECUTE_QUOTE_GAS_SAFETY_MARGIN_PERCENT = 20;
// The next-block target plus eleven blocks deliberately returns the higher amount
// twelve tip blocks early. Overpayment below activation is accepted; underpayment at
// or above activation loses the fee, so clients need an explicit disclosure field.
const DEPLOY_RULE_QUOTE_LOOKAHEAD_BLOCKS = 11;

function executeQuoteGas(actions, xchainFee, blockIndex){
    let baseGas = Number(actions.util.vmGasCost(actions.config['GAS_SCHEDULE'] || {}, 'EXECUTE', 0));
    let estimated = actions.util.bcfloor(actions.util.bcdiv(
        xchainFee, actions.config['GAS_PRICE'], 18));
    let withMargin = Math.ceil(estimated * (100 + EXECUTE_QUOTE_GAS_SAFETY_MARGIN_PERCENT) / 100);
    return Math.min(contractGasCeilingAt(actions.config, blockIndex), Math.max(baseGas, withMargin));
}

// Convert one sequential BATCH run's staged fees into the same quote inputs used by ordinary
// actions. EXECUTE uses its base schedule fee because the chain ledger credits one expected
// base-fee share, so a larger BATCH output cannot buy more execution gas.
async function priceBatchFeeQuote(actions, base, run, feeOutputSats, gasTokenPresent){
    let legs = [], total = actions.util.bcnum(0);
    for(let leg of run.batchFees){
        let fees = Array.isArray(leg.xchainFees) ? leg.xchainFees : [leg.xchainFee || '0'];
        for(let rawFee of fees){
            let fee = actions.util.bcnum(rawFee);
            if(leg.action === 'EXECUTE'){
                if(gasTokenPresent){
                    let gas = actions.util.vmGasCost(actions.config['GAS_SCHEDULE'] || {}, 'EXECUTE', 0);
                    fee = actions.util.bcmul(gas, actions.config['GAS_PRICE'], 8);
                } else {
                    fee = actions.util.bcnum(0);
                }
            }
            legs.push(actions.util.bcformat(fee, 8));
            total = actions.util.bcadd(total, fee, 8);
        }
    }
    // requiredFeeSats keeps the ordinary recommendation (the expected amount, never below the
    // in-order floor), so an oracle move between quote and broadcast still clears the band;
    // minAcceptable carries the exact floor the batch handler enforces.
    let quote = await actions.priceFeeQuote(base, total, feeOutputSats, legs);
    if(Array.isArray(run.subCommands)) quote.subCommands = run.subCommands;
    quote.note = 'BATCH fee is priced from one in-order dry-run of the caller\'s literal wire.';
    let exhausted = Array.isArray(run.subCommands)
        ? run.subCommands.find((sub) => sub && sub.action === 'EXECUTE' && sub.status === 'out_of_resource')
        : null;
    if(exhausted)
        quote.note += ' EXECUTE at position ' + exhausted.position +
            ' exceeded the BATCH gas budget; send it as a standalone EXECUTE to buy a larger budget.';
    if(!gasTokenPresent){
        quote.gasTokenAbsent = true;
        quote.note += ' EXECUTE contributes no fee because the GAS token does not exist at this block.';
    }
    return quote;
}

// How long a public read-only dry-run waits for the block-processing transaction mutex before
// giving up. The default is deliberately well under the explorer's own 5s hop cap,
// because the whole point is that the indexer's structured "busy, retryable" answer wins the
// race against the proxy's transport timeout: losing it is what turned a block-processing
// overlap into a bare 502 UPSTREAM_ERROR and a refused compose in the wallet. It is also
// comfortably above a healthy block's processing time, so on a healthy venue nothing changes.
// Raising it past the hop cap re-creates the 502 it removes.
function feeQuoteAcquireBudgetMs(CONFIG_ENV){
    return parseInt(CONFIG_ENV.INDEXER_FEEQUOTE_ACQUIRE_TIMEOUT_MS, 10) || 2000;
}

// Cap how long a public quote that may enter the VM holds the block-loop mutex.
// Sized so the 2s acquire budget plus this hold fits the explorer's 5s hop.
const VM_QUOTE_HOLD_CAP_MS = 2500;

function feeQuoteRunTimeoutMs(CONFIG_ENV, entersVm){
    let timeoutMs = parseInt(CONFIG_ENV.INDEXER_FEEQUOTE_TIMEOUT_MS, 10) || 10000;
    return entersVm ? Math.min(timeoutMs, VM_QUOTE_HOLD_CAP_MS) : timeoutMs;
}

// True for the give-up thrown by a bounded transaction-mutex acquire (db.acquireTxLock).
function isTxLockBusy(e){
    return !!(e && e.code === 'TX_LOCK_BUSY');
}

function feeQuoteVmBusy(base, timeoutMs, detail){
    return Object.assign(base, {
        valid: false,
        busy: true,
        retryable: true,
        retryAfterMs: timeoutMs,
        error: 'fee quote busy (the isolated contract load check did not finish' +
            (detail ? ': ' + detail : '') + '); retry shortly',
    });
}

function isQuoteVmUnavailable(e){
    return !!(e && (e.code === 'QUOTE_VM_UNAVAILABLE' ||
        /^Watchdog timeout:/.test(String(e.message || e))));
}

// Run the REAL action handler for a proposed action against current committed state inside
// a forced-rollback transaction, and extract the handler's verdict plus the
// XCHAIN-denominated fee it staged (the `fees` row, read back before rollback discards it).
// The single dry-run engine behind the two public read-only surfaces (computeFeeQuote and
// computePreflight) and the raw regtest-only feequotedryrun RPC. Never persists; and
// because in-transaction index_* ids are assigned dense-explicitly (db.createAddress/createTicker MAX(id)+1) they
// roll back with the row, so a dry-run leaves no id skew. That retires the 06-18
// unindexed-source refusal: quoting from a fresh (never-seen) address is a supported case.
//
// `feeOutputs` is the synthetic tx's native-coin output set. When the caller supplies none
// and `probeFeeDestination` is set, a deliberately OVERSIZED fee output is injected so
// LTC/DOGE's mandatory-native detection sees payment-mode 1 and the handler validates and
// records the fee without an XCHAIN debit. The on-chain acceptance rule is lower-bound-only
// (util.validateNativeCoinFee), so oversizing can never be the reason a quote rejects;
// sizing the real output is the caller's job (computeFeeQuote prices the extracted fee).
//
// `feeBalanceTick` (optional) asks for the SOURCE's balance of that tick, read at
// pre-action state inside the same transaction the handler runs in. Advisory only: it
// never changes the verdict, and it degrades to null rather than failing the run.
//
// `acquireTimeoutMs` (optional) time-boxes the WAIT for the transaction mutex,
// which `timeoutMs` never covered: it bounds the run only, and the run cannot start until
// the block loop hands the mutex over. Set by the public read-only surfaces so they answer
// busy-and-retryable rather than queueing behind a whole block; throws TX_LOCK_BUSY, with
// no transaction opened and nothing to unwind.
//
// `rawData` (optional) is the caller's literal wire, dry-run in place of the string rebuilt
// from `action` and `params`; set for handlers that inspect raw TX_DATA (see rawRequestWire).
//
// Returns dryRunOutcome's { blockIndex, blockTime, status, error, xchainFee, guardGasFee, sourceFeeBalance,
// subCommands, legs, oracleFeesOwed, nativeFeeOwed, coinPaymentsOwed, nativeFeeLegs }: xchainFee is the
// staged fee ('0' for a valid zero-fee action, null for a withheld BATCH sum or none staged); the
// trailing fields are probe disclosures, else null (nativeFeeLegs: each eligible AIRDROP leg's fee;
// batchFees: each BATCH sub-command's staged fee after it runs in sequence).
async function dryRunAction({ action, params, source, feeOutputs, probeFeeDestination, timeoutMs, acquireTimeoutMs, label, guardInert, feeProbe, batchFeeQuote, batchFeeQuoteExact, feeBalanceTick, rawData }){
    let dryRunError = null, sourceFeeBalance = null;
    let cancellation = dryRunVm.quoteCancellationMark();
    // Seed BATCH subcommand and multi-leg SEND disclosures: subCommands, legs and
    // the three owed totals stay null for other actions and decoded transactions.
    let verdict = { status: null, feeRecord: null, guardGasFee: null, subCommands: null, legs: null, batchFees: null,
                    oracleFeesOwed: null, nativeFeeOwed: null, coinPaymentsOwed: null };
    // beginTransaction acquires the db transaction mutex (serializes against block processing
    // and reorgs); the finally guarantees rollback + lock release even on a handler throw.
    // Outside the try on purpose: a TX_LOCK_BUSY give-up opened no transaction, so it must
    // not reach the rollback below.
    await this.indexerDb.beginTransaction({ acquireTimeoutMs: acquireTimeoutMs });
    // Read the tip only now, under the mutex: before it, a bare read lands on the block loop's
    // open transaction, and a block committing during the wait would leave the run at the old
    // height over the new state. A failed read is an outage, never a verdict, so it propagates.
    // Judged at tip, not tip+1: see syntheticDryRunTx in dry_run_support.js.
    let blockIndex, blockTime, syntheticTx, admitted;
    try {
        blockIndex = await this.indexerDb.getLatestBlockIndex();
        blockTime  = await this.indexerDb.getBlockTime(blockIndex);
        syntheticTx = syntheticDryRunTx(this, { action, params, source, feeOutputs, probeFeeDestination,
                                                blockIndex, blockTime, guardInert, feeProbe, batchFeeQuote,
                                                batchFeeQuoteExact, rawData });
        admitted = launchGateAdmits(this, syntheticTx);
    } catch(e){
        await rollbackPreservingError(this.indexerDb, e, 'Fee quote pre-read');
        throw e;
    }

    // Answer the launch gate's refusal without running the handler: the block loop skips such a
    // transaction before processTransaction, so the chain never gives it a verdict or a fee.
    if(!admitted){
        await this.indexerDb.rollbackTransaction();
        verdict.status = NOT_ADMITTED_BEFORE_LAUNCH;
        return dryRunOutcome(blockIndex, blockTime, verdict, null, null);
    }
    // Stamp the synthetic height as the block being processed, as openBlockTransaction does,
    // so height-gated db reads and id stamping match the block loop (the field is null at
    // boot and stale after an abandoned block). Restored in the finally, under the lock.
    let previousBlockIndex = this.indexerDb.blockIndex;
    this.indexerDb.blockIndex = syntheticTx.block_index;
    // Fence the dry-run's writes to THIS transaction's epoch, same as the block
    // loop: on watchdog timeout the finally below rolls back and bumps the epoch, but the
    // abandoned processTransaction can still resume and try to write on the shared
    // connection, which by then may belong to a REAL block's transaction. The stale epoch
    // rejects those zombie writes inside the db layer before they reach the driver.
    // runInDryRunEpoch, never runInTxEpoch: the fence is wanted here, consensus authority
    // is not. This IS a public unauthenticated path, and a barrier that keys on the
    // mere presence of a context reads this one as proof of a running block loop.
    let dryRunEpoch = this.indexerDb.currentTxEpoch();
    let dryRunProcessingSettled = true;
    try {
        // The payer's fee-token balance, read under this transaction's epoch fence;
        // advisory, so a failed read is null (see sourceFeeBalanceOrNull).
        if(feeBalanceTick && !this.util.isNull(source))
            sourceFeeBalance = await sourceFeeBalanceOrNull(
                (read) => this.indexerDb.runInDryRunEpoch(dryRunEpoch, read),
                this.indexerDb, source, feeBalanceTick);
        // Bound the synthetic run. The dry-run holds the shared _txLock for the whole
        // handler, so a stuck handler would otherwise wedge block advancement for the full
        // hang; on timeout the catch+finally roll back and release the lock within the
        // caller's bounded window instead.
        let dryRunProcessing = this.indexerDb.runInDryRunEpoch(dryRunEpoch,
            () => this.processTransaction(syntheticTx), cancellation);
        dryRunProcessingSettled = false;
        dryRunProcessing.then(
            () => { dryRunProcessingSettled = true; },
            () => { dryRunProcessingSettled = true; });
        quietAbandonedRun(dryRunProcessing);
        let resultData = await this.util.withTimeout(
            dryRunProcessing,
            timeoutMs,
            label || ('feequote dry-run ' + (action || '')));
        await readDryRunVerdict(this, resultData, verdict);
    } catch(e){
        dryRunError = 'handler threw: ' + ((e && e.message) ? e.message : e);
    } finally {
        // Restore the height BEFORE the rollback: rollbackTransaction releases the lock, and
        // a block waiting on it stamps its own height the moment it gets it.
        try {
            this.indexerDb.blockIndex = previousBlockIndex;
            if(!dryRunProcessingSettled){
                dryRunVm.cancelQuote(cancellation);
                await dryRunVm.discardDryRunVm(this, cancellation.vm);
            }
        } finally {
            await this.indexerDb.rollbackTransaction();
        }
    }

    return dryRunOutcome(blockIndex, blockTime, verdict, dryRunError, sourceFeeBalance);
}

// The denied-action answer for the public feequote. FEE_QUOTE_STATIC actions get a
// real, payable fee sized from the gas schedule (see staticProtocolFee) so a client can build
// the FEE_DESTINATION output on a native-fee chain; everything else keeps the flat refusal,
// worded for the chain it is answering on (advising "pay it in XCHAIN" on LTC/DOGE, which have
// no XCHAIN fee lane, is what made those actions unpayable rather than merely unverified).
//
// A DEPLOY runs only the bounded load-admission probe on this path. `valid` is deliberately
// null, not true: a sized fee is not a complete verdict. The negative verdicts this path can
// reach stay valid:false because they are computed, not assumed.
async function staticFeeQuote(policy, base, action, params, feeOutputSats, source, knownBlockIndex,
                              cancellation){
    // Refuse a name dispatch would re-split into another action (the classifier denies it)
    let malformed = malformedActionAnswer(base, action, false);
    if(malformed) return malformed;
    if(!policy.FEE_QUOTE_STATIC.has(action))
        return Object.assign(base, { supported: false, valid: false, denied: true,
            error: 'native fee pre-flight not supported for ' + action +
                   (this.nativeFeeMandatory()
                    ? ' (no fee quote is available for it on ' + this.config['COIN'] + ')'
                    : ' (pay the fee in XCHAIN)') });

    let quoteDb    = this.indexerDb.apiView();
    let blockIndex = knownBlockIndex == null
        ? await quoteDb.getLatestBlockIndex() : knownBlockIndex;
    dryRunVm.assertQuoteActive(cancellation);
    let blockTime  = await quoteDb.getBlockTime(blockIndex);
    dryRunVm.assertQuoteActive(cancellation);
    base.blockIndex = blockIndex;
    base.blockTime  = blockTime;
    // A DEPLOY cannot enter the committed tip. Price its height-gated work for the
    // earliest block that can contain it while keeping oracle reads anchored to the tip.
    let pricingBlockIndex = action === 'DEPLOY' ? Number(blockIndex) + 1 : blockIndex;

    // A schedule that cannot price the action (a key missing or mistyped) fails CLOSED, back
    // to the refusal: quoting a fee from a half-read schedule is how an output gets under-sized.
    let staticFee = await this.staticProtocolFee(
        action, params, pricingBlockIndex, source, 'native',
        action === 'DEPLOY' ? DEPLOY_RULE_QUOTE_LOOKAHEAD_BLOCKS : 0,
        blockTime, cancellation, false, blockIndex);
    dryRunVm.assertQuoteActive(cancellation);
    if(staticFee === null)
        return Object.assign(base, { supported: false, valid: false, denied: true,
            error: action === 'EXECUTE'
                ? 'native fee pre-flight not supported for EXECUTE; use the explorer /<coin>/api/feequoteexact route or the API-key-gated feequoteexact'
                : 'native fee pre-flight not supported for ' + action });

    base.staticQuote = true;
    base.validated   = false;
    if(staticFee.error)
        return Object.assign(base, { valid: false, error: staticFee.error, xchainFee: null });

    base.gasCost = staticFee.gasCost;
    if(staticFee.sourceGas !== undefined) base.sourceGas = staticFee.sourceGas;
    if(staticFee.gasTokenAbsent) base.gasTokenAbsent = true;
    let quote = await this.priceFeeQuote(base, staticFee.xchainFee, feeOutputSats);
    dryRunVm.assertQuoteActive(cancellation);
    let xchainSettlement = staticFee.xchainSettlement || staticFee;
    if(staticFee.xchainSettlement){
        quote.nativeFeeXchain = quote.xchainFee;
        quote.xchainFee = this.util.bcformat(
            this.util.bcnum(xchainSettlement.xchainFee), 8);
        quote.xchainGasCost = xchainSettlement.gasCost;
    }
    if(quote.valid === true) quote.valid = null;
    if(staticFee.constructorLimitXchainFee !== undefined){
        let chosen = await this.priceFeeQuote({
            blockIndex: base.blockIndex, blockTime: base.blockTime,
        }, staticFee.constructorLimitXchainFee, null);
        dryRunVm.assertQuoteActive(cancellation);
        let allCases = await this.priceFeeQuote({
            blockIndex: base.blockIndex, blockTime: base.blockTime,
        }, staticFee.constructorCeilingXchainFee, null);
        dryRunVm.assertQuoteActive(cancellation);
        Object.assign(quote, {
            leastGasCost: staticFee.leastGasCost,
            leastXchainFee: xchainSettlement.leastXchainFee,
            constructorGasLimit: staticFee.constructorGasLimit,
            constructorLimitGasCost: staticFee.constructorLimitGasCost,
            constructorLimitXchainFee: xchainSettlement.constructorLimitXchainFee,
            constructorLimitRequiredFeeNative: chosen.requiredFeeNative,
            constructorLimitRequiredFeeSatsExact: chosen.requiredFeeSatsExact,
            constructorGasCeiling: staticFee.constructorGasCeiling,
            constructorCeilingGasCost: staticFee.constructorCeilingGasCost,
            constructorCeilingXchainFee: xchainSettlement.constructorCeilingXchainFee,
            constructorCeilingRequiredFeeNative: allCases.requiredFeeNative,
            constructorCeilingRequiredFeeSatsExact: allCases.requiredFeeSatsExact,
        });
        quote.constructorFees = {
            least: {
                gasCost: staticFee.leastGasCost,
                xchain: xchainSettlement.leastXchainFee,
                native: quote.requiredFeeNative,
                nativeSatsExact: quote.requiredFeeSatsExact,
            },
            chosenLimit: {
                gasLimit: staticFee.constructorGasLimit,
                gasCost: staticFee.constructorLimitGasCost,
                xchain: xchainSettlement.constructorLimitXchainFee,
                native: chosen.requiredFeeNative,
                nativeSatsExact: chosen.requiredFeeSatsExact,
            },
            allCases: {
                gasLimit: staticFee.constructorGasCeiling,
                gasCost: staticFee.constructorCeilingGasCost,
                xchain: xchainSettlement.constructorCeilingXchainFee,
                native: allCases.requiredFeeNative,
                nativeSatsExact: allCases.requiredFeeSatsExact,
            },
        };
        if(staticFee.constructorRuleLookahead)
            quote.constructorRuleLookahead = true;
    }
    quote.note = staticFee.gasTokenAbsent
        ? action + ' carries no protocol fee at this block because the GAS token does not exist; no native fee output is required.'
        : action + ' is priced from the gas schedule without running a contract method: the fee is the ' +
          'protocol fee the chain checks the native-coin output against, but on-chain validity ' +
          'is NOT pre-judged. DEPLOY only checks that the module loads within the call budget, ' +
          'using the isolated dry-run VM.';
    if(quote.constructorFees)
        quote.note += ' The least amount covers deployment and source only; chosenLimit funds the requested constructor limit, and allCases covers the protocol ceiling.';
    if(quote.constructorRuleLookahead)
        quote.note += ' This is the higher post-activation amount quoted twelve tip blocks early: overpayment below activation is accepted, while underpayment at or above activation loses the fee.';
    if(staticFee.contractCoinFeeStartHeight !== undefined)
        contractCoinFee.discloseQuote(this.config, blockIndex, quote);
    return quote;
}

async function boundedDeployFeeQuote(policy, base, action, params, feeOutputSats,
                                     source, tipBlockIndex){
    let maxPending = parseInt(policy.CONFIG_ENV.INDEXER_FEEQUOTE_MAX_PENDING, 10) || 8;
    if((this._feeQuotePending || 0) >= maxPending)
        return Object.assign(base, { valid: false, busy: true, retryable: true,
            error: 'fee quote busy (' + maxPending + ' quotes already pending); retry shortly' });

    let timeoutMs = feeQuoteRunTimeoutMs(policy.CONFIG_ENV, true);
    this._feeQuotePending = (this._feeQuotePending || 0) + 1;
    let cancellation = dryRunVm.quoteCancellationMark();
    try {
        let quoteBase = Object.assign({}, base);
        return await this.util.withTimeout(
            this.staticFeeQuote(quoteBase, action, params, feeOutputSats, source, tipBlockIndex,
                cancellation),
            timeoutMs,
            'feequote DEPLOY load probe');
    } catch(e){
        if(!isQuoteVmUnavailable(e)) throw e;
        dryRunVm.cancelQuote(cancellation);
        await dryRunVm.discardDryRunVm(this, cancellation.vm);
        return feeQuoteVmBusy(base, timeoutMs,
            e.code === 'QUOTE_VM_UNAVAILABLE' ? 'dry-run VM unavailable' : 'time limit exceeded');
    } finally {
        this._feeQuotePending--;
    }
}

// Static and exempt answers skip dryRunAction, so apply the block loop's launch gate here.
async function mainnetLaunchRefusal(actions, base, action, params, source, knownBlockIndex){
    if(actions.config['NETWORK'] !== 'mainnet') return null;
    let quoteDb = actions.indexerDb.apiView();
    let blockIndex = knownBlockIndex == null
        ? await quoteDb.getLatestBlockIndex() : knownBlockIndex;
    let tipTime = await quoteDb.getBlockTime(blockIndex);
    let tx = { data: [action].concat(params).join('|'), source: source, block_time: tipTime };
    return launchGateAdmits(actions, tx)
        ? null
        : Object.assign(base, { valid: false, error: NOT_ADMITTED_BEFORE_LAUNCH });
}

// Read-only native-coin fee pre-flight (the public `feequote` JSON-RPC). Phase 2: runs the
// REAL action handler in a forced-rollback dry-run (dryRunAction), so validity is
// authoritative for any quotable action: class-A failures (fee sizing, oracle price) AND
// class-B failures the Phase-1 estimator could never see (insufficient balance, taken
// ticker, expired order, ...), surfaced verbatim in `error`/`status`. The fee is the
// handler's own staged number, so there is no estimator to drift (estimateActionFee is
// retired) and no supported-subset restriction. The VM/compound actions in
// FEE_QUOTE_DENYLIST never reach the engine on the keyless path. DEPLOY and legacy EXECUTE get
// a schedule-priced, verdict-free quote; activated native-metered EXECUTE is refused without an
// amount there and dry-runs only on the API-key-gated feequoteexact (exact === true). XEXEC
// stays unquotable. On mandatory-native chains BATCH uses one bounded run of its literal wire
// and prices the fees each sub-command staged in sequence. Never persists.
//
// Guardrails for a public endpoint: quotes serialize against the block loop on the db
// transaction mutex, so each is time-boxed (INDEXER_FEEQUOTE_TIMEOUT_MS, default 10s,
// instead of the 300s block watchdog; a run that may enter the VM is further capped at
// VM_QUOTE_HOLD_CAP_MS) and admission-capped
// (INDEXER_FEEQUOTE_MAX_PENDING, default 8; beyond it callers get a retryable busy error
// rather than a queue that could starve block processing).
// `feeOutputSats` (optional) is the proposed output value in satoshis.
async function computeFeeQuote(policy, { action, params, source, feeOutputSats }, exact){
    let feeDestination = this.config['ADDRESS'] ? this.config['ADDRESS']['FEE_DESTINATION'] : null;
    let rawAction = action, rawParams = params;
    ({ action, params } = normalizeQuoteRequest(this.actionAliases, action, params));
    let rawData = rawRequestWire(action, rawAction, rawParams);
    let base = feeQuoteBase(this, action, feeDestination);
    let spellingRefusal = nonCanonicalActionAnswer(base, this.actionAliases, rawAction, action);
    if(spellingRefusal) return spellingRefusal;

    // Native-coin fees are off unless a real FEE_DESTINATION is configured.
    if(!isUsableFeeDestination(feeDestination))
        return Object.assign(base, { supported: false, valid: false, error: 'native coin fee not enabled (no FEE_DESTINATION configured)' });
    let batchNativeQuote = action === 'BATCH' && this.nativeFeeMandatory();
    let quoteDb = this.indexerDb.apiView();
    let tipBlockIndex = (action === 'EXECUTE' || action === 'DEPLOY' || batchNativeQuote)
        ? await quoteDb.getLatestBlockIndex() : null;
    // Only the API-key-gated feequoteexact may run a metered EXECUTE in the VM. The keyless
    // feequote falls to staticFeeQuote, whose pricer refuses metered EXECUTE without an amount.
    let meteredExecuteQuote = exact === true && action === 'EXECUTE' &&
        executeNativeMeteredGasActive(this, tipBlockIndex);
    let batchExecuteAllowed = exact === true && batchNativeQuote &&
        executeNativeMeteredGasActive(this, tipBlockIndex);

    // Single classification path (classifyFeeQuoteAction) shared with the conformance test;
    // it re-applies the same trim/uppercase/de-alias normalization (idempotent on the already
    // normalized `action` above) and preserves deny-before-exempt ordering.
    let feeClass = policy.classifyFeeQuoteAction(action);
    if((feeClass === 'denied' && policy.FEE_QUOTE_STATIC.has(action)) || feeClass === 'exempt'){
        let launchRefusal = await mainnetLaunchRefusal(this, base, action, params, source, tipBlockIndex);
        if(launchRefusal) return launchRefusal;
    }
    if(feeClass === 'denied' && !meteredExecuteQuote && !batchNativeQuote){
        let deployLoadQuote = action === 'DEPLOY' && contractLoadBudgetActive(
            this.config,
            Number(tipBlockIndex) + 1 + DEPLOY_RULE_QUOTE_LOOKAHEAD_BLOCKS);
        if(deployLoadQuote)
            return await boundedDeployFeeQuote.call(this, policy, base, action, params,
                feeOutputSats, source, tipBlockIndex);
        return await this.staticFeeQuote(base, action, params, feeOutputSats, source,
            tipBlockIndex);
    }
    if(feeClass === 'exempt')
        return exemptFeeQuote(base, action);
    if(batchNativeQuote){
        let forbidden = this.batchProbeForbiddenSubAction(params, batchExecuteAllowed, rawData);
        if(forbidden)
            return Object.assign(base, { supported: false, denied: true, valid: false,
                deniedSubAction: forbidden,
                error: 'native fee quote not supported for BATCH with a ' + forbidden +
                       ' sub-command (the public quote cannot safely run it)' });
    }

    let maxPending = parseInt(policy.CONFIG_ENV.INDEXER_FEEQUOTE_MAX_PENDING, 10) || 8;
    if((this._feeQuotePending || 0) >= maxPending)
        return Object.assign(base, { valid: false, busy: true, retryable: true,
            error: 'fee quote busy (' + maxPending + ' quotes already pending); retry shortly' });

    // Kill the dry-run VM worker at this timeout, which bounds the mutex hold.
    let timeoutMs = feeQuoteRunTimeoutMs(policy.CONFIG_ENV, meteredExecuteQuote || batchExecuteAllowed);
    let acquireMs = feeQuoteAcquireBudgetMs(policy.CONFIG_ENV);
    this._feeQuotePending = (this._feeQuotePending || 0) + 1;
    let run;
    try {
        run = await this.dryRunAction({
            action, params, source, rawData,
            probeFeeDestination: feeDestination,
            timeoutMs: timeoutMs,
            acquireTimeoutMs: acquireMs,
            label: (exact === true ? 'feequoteexact ' : 'feequote ') + action,
            // Public unauthenticated path: a controller guard must never enter the VM
            // here (see invokeController). feequotedryrun deliberately omits this.
            guardInert: true,
            // No transaction exists yet, so output-matching fee checks are unanswerable.
            feeProbe: true,
            batchFeeQuote: batchNativeQuote,
            batchFeeQuoteExact: batchNativeQuote && exact === true
        });
    } catch(e){
        // Block processing still holds the transaction mutex. The admission cap
        // above cannot see this: it counts pending QUOTES, so a single quote arriving
        // during a slow block sailed past it and then waited out the whole block. Answer
        // the same retryable busy shape, in the budget rather than in block-time, so the
        // caller retries instead of reading a proxy timeout as an outage.
        if(isTxLockBusy(e))
            return feeQuoteLockBusy(base, acquireMs);
        if(!meteredExecuteQuote) throw e;
        run = {
            blockIndex: tipBlockIndex,
            blockTime: await quoteDb.getBlockTime(tipBlockIndex),
            status: null,
            error: 'handler threw: ' + ((e && e.message) ? e.message : e),
        };
    } finally {
        this._feeQuotePending--;
    }
    // A metered EXECUTE whose dry run did not finish has no gas estimate. Answer the
    // retryable no-verdict shape with no amount, never a base-only fee: a caller that paid
    // only the base would run out of gas and lose the fee.
    if(isIncompleteDryRun(run))
        return feeQuoteNoVerdict(base, run);
    if(batchNativeQuote && Array.isArray(run.subCommands)){
        let refused = run.subCommands.find((sub) => sub && sub.refused);
        if(refused)
            return Object.assign(base, { supported: false, denied: true, valid: false,
                deniedSubAction: refused.action,
                error: 'native fee quote not supported for BATCH with a ' + refused.action +
                       ' sub-command (' + refused.refused + ')' });
    }
    if(batchNativeQuote && run.status === 'valid' &&
       (!Array.isArray(run.batchFees) ||
        (Array.isArray(run.subCommands) && run.batchFees.length !== run.subCommands.length)))
        return feeQuoteNoVerdict(base, Object.assign({}, run,
            { error: run.error || 'batch fee read-back did not finish' }));

    base.blockIndex = run.blockIndex;
    base.blockTime  = run.blockTime;
    base.status     = run.status;
    base.validated  = true;

    let verdictQuote = dryRunVerdictQuote(this, base, run, action);
    let quote;
    let tokenPresent = true;
    if(!verdictQuote && (batchNativeQuote || meteredExecuteQuote))
        tokenPresent = await this.gasTokenPresent(run.blockIndex, null);
    // Apply the contract notice only to EXECUTE shares, leaving other BATCH fees due today.
    let contractCall = meteredExecuteQuote || (batchNativeQuote && Array.isArray(run.batchFees) &&
        run.batchFees.some(leg => leg.action === 'EXECUTE'));
    let gasTokenPresent = tokenPresent || (contractCall && contractCoinFee.quoteDue(this.config, run.blockIndex));
    if(!verdictQuote && batchNativeQuote){
        quote = await priceBatchFeeQuote(this, base, run, feeOutputSats, gasTokenPresent);
    } else if(!verdictQuote && meteredExecuteQuote){
        if(!gasTokenPresent){
            base.gasTokenAbsent = true;
            base.gasCost = 0;
            quote = await this.priceFeeQuote(base, '0', feeOutputSats);
            quote.note = 'EXECUTE carries no protocol fee at this block because the GAS token does not exist; no native fee output is required.';
        } else {
            base.estimatedGasCost = this.util.bcfloor(this.util.bcdiv(
                run.xchainFee, this.config['GAS_PRICE'], 18));
            base.gasSafetyMarginPercent = EXECUTE_QUOTE_GAS_SAFETY_MARGIN_PERCENT;
            base.gasCost = executeQuoteGas(this, run.xchainFee, run.blockIndex);
            quote = await this.priceFeeQuote(base,
                this.util.bcmul(base.gasCost, this.config['GAS_PRICE'], 8), feeOutputSats);
            quote.note = 'EXECUTE fee includes a ' + EXECUTE_QUOTE_GAS_SAFETY_MARGIN_PERCENT +
                '% dry-run gas safety margin, floored at the base fee and capped at the protocol ceiling.';
        }
    } else {
        quote = verdictQuote || await this.priceFeeQuote(base, run.xchainFee, feeOutputSats, run.nativeFeeLegs);
    }
    if(!tokenPresent && contractCall)
        contractCoinFee.discloseQuote(this.config, run.blockIndex, quote,
            batchNativeQuote ? 'EXECUTE share of the quoted protocol fee' : undefined);
    // Disclose native payments the probe assumed, as the pre-flight does. The probe skips their
    // output checks, so valid:true alone hides additional native outputs the chain requires.
    if(run.status === 'valid' && run.oracleFeesOwed) quote.oracleFeesOwed = run.oracleFeesOwed;
    if(run.status === 'valid' && run.coinPaymentsOwed) quote.coinPaymentsOwed = run.coinPaymentsOwed;
    return quote;
}

async function computeFeeQuoteExact(policy, request){
    return await computeFeeQuote.call(this, policy, request, true);
}

// Wire-string pre-scan for the BATCH pre-flight: the FIRST sub-command the probe path must
// refuse to dispatch, or null when every sub-command is safe to run.
//
// Best-effort pre-filter over the normalized, per-element-trimmed params. It uses the same
// split shape as batch/validate.js readCommands, but that handler splits the caller's raw
// wire. Padding around the version can therefore make its prefix strip miss while this one
// matches, so either side can read a different first command. This scan also trims and
// de-aliases unconditionally (batch/sub_command.js normalizeSubAction only de-aliases
// at/after BATCH_SUBACTION_NORMALIZATION), while an unrecognized FORMAT leaves the prefix
// unstripped and reads element 0 as the forbidden `BATCH`.
//
// This runs BEFORE the dry-run takes the block-loop mutex, so a batch carrying a VM
// sub-action costs the node one string scan rather than a transaction. It is NOT the
// load-bearing guard: batch/index.js dispatchSubCommands re-checks each dispatched name (see
// isBatchProbeForbiddenSubAction).
function batchProbeForbiddenSubAction(policy, params, allowExecute, rawData){
    let format   = this.util.getFormatVersion(params[0]);
    let commands = (typeof rawData === 'string' ? rawData : ['BATCH'].concat(params).join('|')).split(';');
    commands[0]  = commands[0].replace('BATCH|' + format + '|', '');
    for(let command of commands){
        let name = String(command).split('|')[0];
        if(policy.isBatchProbeForbiddenSubAction(name) &&
           !(allowExecute === true && String(name).trim().toUpperCase() === 'EXECUTE'))
            return String(name).trim().toUpperCase();
    }
    return null;
}

// Public validity-first pre-flight. Answers "would the indexer accept this action?"
// decoupled from native-coin fee support: unlike computeFeeQuote (which returns
// supported:false when no FEE_DESTINATION is configured, conflating "no fee config" with
// "didn't run"), this reports supported:true whenever the handler actually ran, and its
// verdict is the action's on-chain validity STATUS. Reuses the same forced-rollback dry-run
// engine, the same admission cap + timeout, and guardInert:true (controller guards never
// enter the VM on this unauthenticated surface). VM actions stay denylisted; settlement/
// lifecycle actions stay feeExempt (no dry-runnable verdict). A block-height-keyed memo
// (this._preflightMemo) collapses identical same-height re-runs. Echoes the dry-run's own
// `xchainFee` but no PRICING fields: converting that to a native-coin output is
// computeFeeQuote's job. Surfaced publicly via the explorer's /{COIN}/api/preflight
// proxy. Never persists (the dry-run always rolls back).
//
// The fee settlement mode (probe output or XCHAIN balance debit) is chosen by
// resolvePreflightFeeMode (actions_class/quote_answers.js), whose note says why the
// verdict is only truthful when that mode matches the payer's real transaction. Where XCHAIN and
// the coin can both pay, preflight_fee_lane.js also reads the caller's outputs and its silence.
async function computePreflight(policy, { action, params, source, feeMode, feeOutputs }){
    let coin           = this.config['COIN'];
    let probeDest      = usableFeeDestination(this.config);
    let feeTick        = this.config['GAS'];
    let rawAction      = action, rawParams = params;
    // Normalize for classification and routing; exact wire spelling is checked below.
    ({ action, params } = normalizeQuoteRequest(this.actionAliases, action, params));
    // Raw-wire handlers are dry-run on the caller's literal wire (see rawRequestWire). The
    // BATCH gate below judges the normalized form; batch/index.js dispatchSubCommands re-checks
    // each name the wire really dispatches.
    let rawData = rawRequestWire(action, rawAction, rawParams);
    let base = { supported: true, action: action, coin: coin };
    let spellingRefusal = nonCanonicalActionAnswer(base, this.actionAliases, rawAction, action);
    if(spellingRefusal) return spellingRefusal;

    // Same classification path as the fee-quote gate (deny-before-exempt).
    let feeClass = policy.classifyFeeQuoteAction(action);
    let refusal  = preflightGateAnswer(this, base, action, params, feeClass);
    if(refusal) return await nameDeniedFee(this, refusal, { action, params, source, feeMode, feeOutputs, probeDest });

    // Verdict memo keyed on (action, params, source, blockIndex, fee lane). A new tip
    // changes the key; so does the settlement mode, whose verdicts genuinely differ.
    let blockIndex = await this.indexerDb.apiView().getLatestBlockIndex();
    let lane       = await preflightFeeLane(this, { feeMode, feeOutputs, probeDest }, blockIndex);
    // Keyed on the literal wire for raw-wire handlers, whose verdict depends on bytes normalization drops
    let memoKey    = this._preflightMemo.key(action, (rawData === null) ? params : rawData, source, blockIndex, lane.variant);
    let cached     = this._preflightMemo.get(memoKey);
    if(cached) return Object.assign({}, cached, { cached: true });

    let maxPending = parseInt(policy.CONFIG_ENV.INDEXER_FEEQUOTE_MAX_PENDING, 10) || 8;
    if((this._feeQuotePending || 0) >= maxPending)
        return Object.assign(base, { valid: null, busy: true, retryable: true,
            error: 'pre-flight busy (' + maxPending + ' dry-runs already pending); retry shortly' });

    let timeoutMs = parseInt(policy.CONFIG_ENV.INDEXER_FEEQUOTE_TIMEOUT_MS, 10) || 10000;
    let acquireMs = feeQuoteAcquireBudgetMs(policy.CONFIG_ENV);
    this._feeQuotePending = (this._feeQuotePending || 0) + 1;
    let run;
    try {
        run = await runPreflightLane(this, lane, action, probeDest, (settlement) => this.dryRunAction({
            action, params, source, rawData,
            ...settlement,
            timeoutMs: timeoutMs,
            acquireTimeoutMs: acquireMs,
            label: 'preflight ' + action,
            guardInert: true,
            // Same reason as computeFeeQuote, and it bites harder here: this surface
            // answers "would the network accept this?", and in xchain fee mode it
            // passes no probe output at all.
            feeProbe: true,
            feeBalanceTick: feeTick
        }));
    } catch(e){
        // Same give-up as computeFeeQuote: block processing holds the mutex, so
        // answer busy-and-retryable in the budget rather than queueing behind the block.
        // Never memoized - a busy answer is the absence of a verdict, not a verdict.
        if(isTxLockBusy(e))
            return preflightLockBusy(base, acquireMs);
        throw e;
    } finally {
        this._feeQuotePending--;
    }

    // An incomplete run is never memoized, even with a partial STATUS.
    if(isIncompleteDryRun(run))
        return preflightNoVerdict(base, run);

    // A block committed during the wait can open the fee lane, or bring XCHAIN, under this run
    if(run.blockIndex !== blockIndex &&
       (await preflightFeeLane(this, { feeMode, feeOutputs, probeDest }, run.blockIndex)).variant !== lane.variant)
        return preflightNoVerdict(base, Object.assign({}, run, { error: 'the fee rules changed with block ' + run.blockIndex }));

    let result = applyUnstatedFee(this, lane, action, preflightResult(this, base, run, lane.mode, feeTick));
    // File it under the height the run read under the mutex, which a block committing
    // during the wait moves past the tip read above (that one only looks up the memo).
    this._preflightMemo.set(this._preflightMemo.key(action, (rawData === null) ? params : rawData,
        source, run.blockIndex, lane.variant), result);
    return result;
}

// The methods as Actions.prototype installs them, each bound to the loader's `policy`:
// { classifyFeeQuoteAction, isBatchProbeForbiddenSubAction, FEE_QUOTE_STATIC, CONFIG_ENV }.
// actions/index.js hands it in rather than this file requiring it, because a part that
// required its own loader would receive it half-built, and because a suite that reloads the
// loader under a fresh config (test/helpers/fresh_config.js) then gets these methods on that
// same config instead of the one this cached module first saw.
function quoteSurfaceMethods(policy){
    return {
        dryRunAction,
        staticFeeQuote(base, action, params, feeOutputSats, source, knownBlockIndex, cancellation){
            return staticFeeQuote.call(this, policy, base, action, params, feeOutputSats, source,
                knownBlockIndex, cancellation);
        },
        computeFeeQuote(request, exact){ return computeFeeQuote.call(this, policy, request, exact); },
        computeFeeQuoteExact(request){ return computeFeeQuoteExact.call(this, policy, request); },
        batchProbeForbiddenSubAction(params, allowExecute, rawData){
            return batchProbeForbiddenSubAction.call(this, policy, params, allowExecute, rawData);
        },
        computePreflight(request){ return computePreflight.call(this, policy, request); }
    };
}

module.exports = quoteSurfaceMethods;
