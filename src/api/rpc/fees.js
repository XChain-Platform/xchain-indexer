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
 * XChain Indexer - JSON-RPC fee family: fee quotes, the fee schedule, pre-flight and the opt-in dry-run.
 *
 * Each group factory below closes over the context object src/api.js builds
 * (apiContext) and returns its methods verbatim; src/api/rpc/index.js merges
 * every family into the one controller the JSON-RPC router dispatches on.
 *
 ********************************************************************/

const { getLogger } = require('../../observability/index.js');
const { fitsUtf8mb3 } = require('../../db/utf8mb3.js');
const rpcParams = require('./params.js');

const hasOwn = (object, property) => Object.prototype.hasOwnProperty.call(object, property);
const PARAMS_TYPE_ERROR = 'params must be a pipe-delimited string or an array of strings, numbers, booleans or null';
const QUOTE_SOURCE_MAX_LENGTH = 4096;
const QUOTE_PARAMS_MAX_BYTES = 390000;
const FEE_MODE_MAX_LENGTH = 16;
const FEE_OUTPUT_MAX_LENGTH = 32;
const FEE_OUTPUTS_MAX = 100;
const FEE_OUTPUT_ADDRESS_MAX_LENGTH = 128;
const FEE_OUTPUTS_ERROR = 'feeOutputs must be an array of at most ' + FEE_OUTPUTS_MAX +
    ' { address, value } objects, with value a decimal amount in coins';

function indexerNotReady(message){
    return { error: message, code: 'INDEXER_NOT_READY', retryable: true };
}

function indexerInternal(message){
    return { error: message, code: 'INDEXER_INTERNAL' };
}

function invalidQuoteParams(params){
    let primitive = value => value == null || ['string', 'number', 'boolean'].includes(typeof value);
    if(!primitive(params) && !(Array.isArray(params) && params.every(primitive)))
        return { error: PARAMS_TYPE_ERROR };
    let wire = Array.isArray(params)
        ? params.map(value => value == null ? '' : String(value)).join('|')
        : String(params == null ? '' : params);
    if(Buffer.byteLength(wire, 'utf8') > QUOTE_PARAMS_MAX_BYTES)
        return { error: 'params must be at most ' + QUOTE_PARAMS_MAX_BYTES + ' bytes' };
    return null;
}

// The bound is in UTF-8 bytes to match the public proxy; the character bound runs first
// so a type or length failure never reaches the byte count.
function quoteSource(value){
    let parsed = rpcParams.string(value, { name: 'source', maxLength: QUOTE_SOURCE_MAX_LENGTH });
    if(parsed.error) return parsed;
    if(typeof parsed.value === 'string' && Buffer.byteLength(parsed.value, 'utf8') > QUOTE_SOURCE_MAX_LENGTH)
        return { error: 'source must be at most ' + QUOTE_SOURCE_MAX_LENGTH + ' bytes' };
    return parsed;
}

function feeOutput(value){
    if(value === undefined || value === null) return { value };
    if((typeof value !== 'string' && typeof value !== 'number') ||
       String(value).length > FEE_OUTPUT_MAX_LENGTH)
        return { error: 'feeOutputSats must be a string or number of at most 32 characters' };
    return { value };
}

// The outputs a caller says its transaction has, reduced to the two fields the chain reads.
// An output without an address (OP_RETURN) is kept as one that pays nobody.
function preflightFeeOutputs(value){
    if(value === undefined || value === null) return { value: undefined };
    if(!Array.isArray(value) || value.length > FEE_OUTPUTS_MAX) return { error: FEE_OUTPUTS_ERROR };
    let outputs = [];
    for(let output of value){
        if(output === null || typeof output !== 'object' || Array.isArray(output)) return { error: FEE_OUTPUTS_ERROR };
        let address = output.address === undefined ? null : output.address;
        let amount  = ['string', 'number'].includes(typeof output.value) ? String(output.value) : '';
        if((address !== null && (typeof address !== 'string' || address.length > FEE_OUTPUT_ADDRESS_MAX_LENGTH)) ||
           amount.length > FEE_OUTPUT_MAX_LENGTH || !/^\d+(\.\d+)?$/.test(amount))
            return { error: FEE_OUTPUTS_ERROR };
        outputs.push({ address, value: amount });
    }
    return { value: outputs };
}

// A fee quote may still be resolving the tip time when rollback clears the block loop's
// memos. Fail closed unless the API view owns distinct memo objects, otherwise the late
// read can refill an inherited consensus cache with data from the orphaned chain.
function timeMemoIsolatedApiView(db){
    let view = db.apiView();
    for(const property of ['_blockTimeCache', '_protocolTimeCache']){
        if(hasOwn(db, property) && (!hasOwn(view, property) || view[property] === db[property]))
            throw new Error('API database view does not isolate ' + property);
    }
    return view;
}

// The opt-in dry-run is decided here, once per boot, from the ENABLE_DRYRUN flag
// src/api.js derives; see that flag's note for why the method is gated at all.
function buildFeesRpc(ctx){
    let rpc = Object.assign({}, feeQuoteRpc(ctx), oracleFeeQuoteRpc(ctx), preflightRpc(ctx));

    // Unregister the opt-in dry-run unless explicitly enabled on a regtest node
    // (see ENABLE_DRYRUN). Removing the method means a non-regtest / unflagged node
    // returns method-not-found instead of exposing unauthenticated VM execution.
    if(!ctx.ENABLE_DRYRUN)
        delete rpc.feequotedryrun;
    else
        getLogger().warn('WARNING: feequotedryrun is ENABLED (regtest + INDEXER_ENABLE_DRYRUN). It runs the real VM in a rolled-back txn; keep this node isolated.');
    return rpc;
}

function feeQuoteRpc({ indexer, GATED_EXEC_METHODS }){
    let rpc = {
        // Read-only native-coin fee pre-flight. Phase 2: runs the REAL action handler in a
        // forced-rollback dry-run (Actions.computeFeeQuote), so `valid`/`error` are the
        // handler's own verdict for ANY quotable action (class-A fee/price failures AND
        // class-B action failures: insufficient balance, taken ticker, ...), and the fee is
        // the handler's staged number valued at current oracle prices, judged (optionally)
        // against the on-chain tolerance. Nothing persists. VM/compound actions never reach the
        // dry-run engine here: DEPLOY and pre-activation EXECUTE answer with a schedule-priced
        // fee carrying `valid:null` (payable, unverified), native-metered EXECUTE is refused
        // without an amount (feequoteexact prices it), XEXEC stays unquotable. Quotes are
        // admission-capped and time-boxed so this public read can't starve the block loop
        // (see computeFeeQuote).
        // Public read (surfaced to wallets/SDK via the explorer proxy); not a write or
        // federation method.
        // Body: { action, params, source, feeOutputSats? }
        async feequote({action, params, source, feeOutputSats}){
            if(!action || typeof action !== 'string')
                return { error: 'action is required' };
            let paramsError = invalidQuoteParams(params);
            if(paramsError) return paramsError;
            let parsedSource = quoteSource(source);
            if(parsedSource.error) return parsedSource;
            let parsedFeeOutput = feeOutput(feeOutputSats);
            if(parsedFeeOutput.error) return parsedFeeOutput;
            if(!indexer.indexerDb || !indexer.actions)
                return indexerNotReady('indexer not ready');
            try {
                return await indexer.actions.computeFeeQuote({
                    action, params, source: parsedSource.value, feeOutputSats: parsedFeeOutput.value
                }, false);
            } catch (err) {
                getLogger().error('feequote error:', err);
                return indexerInternal('failed to compute fee quote');
            }
        },

        async feequoteexact({action, params, source, feeOutputSats}){
            if(!action || typeof action !== 'string')
                return { error: 'action is required' };
            let paramsError = invalidQuoteParams(params);
            if(paramsError) return paramsError;
            let parsedSource = quoteSource(source);
            if(parsedSource.error) return parsedSource;
            let parsedFeeOutput = feeOutput(feeOutputSats);
            if(parsedFeeOutput.error) return parsedFeeOutput;
            if(!indexer.indexerDb || !indexer.actions)
                return indexerNotReady('indexer not ready');
            try {
                return await indexer.actions.computeFeeQuoteExact({
                    action, params, source: parsedSource.value, feeOutputSats: parsedFeeOutput.value
                });
            } catch (err) {
                getLogger().error('feequoteexact error:', err);
                return indexerInternal('failed to compute exact fee quote');
            }
        },

        // Read-only native-coin fee schedule + current oracle prices. Lets a client display the
        // gas schedule / tolerance band and rough-estimate a native fee before a per-action
        // feequote. Public read (surfaced to wallets/SDK via the explorer proxy).
        async feeschedule(){
            if(!indexer.indexerDb || !indexer.actions)
                return indexerNotReady('indexer not ready');
            try {
                return await indexer.actions.getFeeSchedule();
            } catch (err) {
                getLogger().error('feeschedule error:', err);
                return indexerInternal('failed to fetch fee schedule');
            }
        },
    };
    if(!(GATED_EXEC_METHODS instanceof Set) || !GATED_EXEC_METHODS.has('feequoteexact'))
        delete rpc.feequoteexact;
    return rpc;
}

// Oracle usage fee quote. A Mode B dispenser (ORACLE_ADDRESS set) must
// carry a native-coin output paying the oracle operator, sized from the escrow
// this action adds. A payer calls this to learn the amount, then adds the output.
//
// Backed by the SAME utility.quoteOracleFee() the consensus check calls, so a
// quote and an acceptance can never drift apart; a drift would either reject an
// honest create or underpay the oracle. Unlike feequote this needs no dry-run:
// the amount is a pure function of the two oracle prices and the escrow.
//
// Body: { oracleAddress, giveCoin, giveTick, fiatCode, getCoin, giveEscrow, blockTime? }
// blockTime defaults to the indexer's current tip time; a caller quoting for a
// specific block may pass one.
function parseOracleFeeQuoteParams(values){
    let parsed = {};
    for(const [name, maxLength, required] of [
        ['oracleAddress', 100, true], ['giveCoin', 10, false],
        ['giveTick', 250, true], ['fiatCode', 10, true], ['getCoin', 10, false],
    ]){
        let result = rpcParams.string(values[name], { name, maxLength, required });
        if(result.error) return result;
        parsed[name] = result.value;
    }
    let blockTime = rpcParams.optionalInteger(values.blockTime, { name: 'blockTime', min: 1 });
    if(blockTime.error) return blockTime;
    parsed.blockTime = blockTime.value;
    let giveEscrow = parseGiveEscrow(values.giveEscrow);
    if(giveEscrow.error) return giveEscrow;
    parsed.giveEscrow = giveEscrow.value;
    return { value: parsed };
}

// An omitted escrow stays omitted (the quote sizes it as zero). A present one
// must have the text shape the dispenser create check accepts, minus sign,
// exponent and hex forms: digits with at most one fractional part, so a
// zero-padded "007" or "5." is quoted exactly as consensus would accept it
// while a negative or exponent value is refused.
const ESCROW_TEXT = /^[0-9]+(\.[0-9]*)?$/;
function parseGiveEscrow(value){
    if(value === undefined || value === null) return { value };
    if((typeof value !== 'string' && typeof value !== 'number') ||
       !ESCROW_TEXT.test(String(value)) || String(value).length > 80)
        return { error: 'giveEscrow must be a non-negative decimal' };
    return { value };
}

function oracleFeeQuoteRpc({ indexer }){
    return {
        async oraclefeequote({oracleAddress, giveCoin, giveTick, fiatCode, getCoin, giveEscrow, blockTime}){
            if(!oracleAddress || !giveTick || !fiatCode)
                return { error: 'oracleAddress, giveTick and fiatCode are required' };
            let parsedResult = parseOracleFeeQuoteParams({ oracleAddress, giveCoin, giveTick,
                                                           fiatCode, getCoin, giveEscrow, blockTime });
            if(parsedResult.error) return parsedResult;
            let parsed = parsedResult.value;
            if(!indexer.indexerDb || !indexer.util)
                return indexerNotReady('indexer not ready');
            // oracle_prices is utf8mb3, so a key holding a character above U+FFFF names no
            // oracle row: answer what an unknown ASCII key gets, without the bind that would
            // throw errno 1267 (Illegal mix of collations). The consensus readers stay as is.
            if(![parsed.oracleAddress, parsed.giveCoin, parsed.giveTick, parsed.fiatCode]
                .every(v => v == null || fitsUtf8mb3(v)))
                return { valid: false, error: 'invalid: ORACLE_ADDRESS (no effective oracle price)' };
            try {
                let db = timeMemoIsolatedApiView(indexer.indexerDb);
                let ts = parsed.blockTime;
                if(ts === undefined || ts === null){
                    let tip = await db.getLatestBlockIndex();
                    ts = Number(await db.getBlockTime(tip)) || 0;
                }
                if(!Number.isFinite(ts) || ts <= 0)
                    return indexerNotReady('no indexed block to quote against');
                let feeDispenser = {
                    ORACLE_ADDRESS: parsed.oracleAddress,
                    GIVE_COIN:      parsed.giveCoin || indexer.config['COIN'],
                    GIVE_TICK:      parsed.giveTick,
                    FIAT_CODE:      parsed.fiatCode,
                    GET_COIN:       parsed.getCoin  || indexer.config['COIN'],
                    GIVE_ESCROW:    parsed.giveEscrow,
                };
                let quote = await indexer.util.quoteOracleFee(ts, feeDispenser, db);
                if(!quote.valid)
                    return { valid: false, error: quote.error };
                let settlementGap = await indexer.util.findSettlementPriceGap({
                    ORACLE_ADDRESS: feeDispenser.ORACLE_ADDRESS,
                    GIVE_COIN:      feeDispenser.GIVE_COIN,
                    GIVE_TICK:      feeDispenser.GIVE_TICK,
                    FIAT:           feeDispenser.FIAT_CODE,
                    GET_COIN:       feeDispenser.GET_COIN,
                }, ts, Number(indexer.config['FIAT_DISPENSER_PRICE_WINDOW']) || 86400, db);
                if(settlementGap)
                    return { valid: false, error: settlementGap };
                let native = indexer.util.bcformat(quote.expectedFee, 8);
                let satsExact = indexer.util.bcformat(
                                    indexer.util.bcmul(quote.expectedFee, '100000000', 0), 0);
                return {
                    valid:             true,
                    oracleAddress:     parsed.oracleAddress,
                    blockTime:         ts,
                    requiredFeeNative: native,
                    requiredFeeSats:   Number(satsExact),
                    requiredFeeSatsExact: satsExact,
                    belowDust:         !!quote.belowDust,
                    note:              quote.belowDust
                        ? 'fee is below the dust threshold; no output required'
                        : 'add a native-coin output of at least this amount to ' + parsed.oracleAddress
                };
            } catch (err) {
                getLogger().error('oraclefeequote error:', err);
                return indexerInternal('failed to compute oracle fee quote');
            }
        },
    };
}

function preflightRpc({ indexer }){
    return {
        // Public validity-first pre-flight: "would the indexer accept this action?"
        // decoupled from native-coin fee support. Same forced-rollback dry-run engine and the
        // same admission cap / timeout / guardInert as feequote, but the response is the
        // action's validity STATUS (not a fee band), and supported:true whenever the handler
        // actually ran. VM actions stay denylisted; settlement/lifecycle actions stay
        // feeExempt. Height-keyed memo collapses same-height re-runs. Public read (surfaced to
        // wallets/SDK via the explorer /{COIN}/api/preflight proxy); NOT gated like
        // feequotedryrun. Never persists.
        // `feeMode` ('xchain' | 'native', optional) says how the caller's real transaction will
        // settle the protocol fee, because the verdict differs: the XCHAIN mode debits
        // the payer's balance and the native mode pays a coin output. Omitted, it is XCHAIN on BTC
        // and the coin elsewhere, until shortly before the all-chains XCHAIN fee height
        // (feeModeRequiredHeight in feeschedule). Off BTC, from there on, `feeOutputs`
        // ([{ address, value }], value in coins) are the transaction's own outputs and decide
        // instead, and a caller giving neither is refused (feeModeNeeded) where XCHAIN is due.
        // Body: { action, params, source, feeMode?, feeOutputs? }
        async preflight({action, params, source, feeMode, feeOutputs}){
            if(!action || typeof action !== 'string')
                return { error: 'action is required' };
            let paramsError = invalidQuoteParams(params);
            if(paramsError) return paramsError;
            let parsedSource = quoteSource(source);
            if(parsedSource.error) return parsedSource;
            let parsedMode = rpcParams.string(feeMode, {
                name: 'feeMode', maxLength: FEE_MODE_MAX_LENGTH
            });
            if(parsedMode.error) return parsedMode;
            let parsedOutputs = preflightFeeOutputs(feeOutputs);
            if(parsedOutputs.error) return parsedOutputs;
            if(!indexer.indexerDb || !indexer.actions)
                return indexerNotReady('indexer not ready');
            try {
                return await indexer.actions.computePreflight({
                    action, params, source: parsedSource.value, feeMode: parsedMode.value,
                    feeOutputs: parsedOutputs.value
                });
            } catch (err) {
                getLogger().error('preflight error:', err);
                return indexerInternal('failed to compute pre-flight');
            }
        },

        // OPT-IN raw dry-run: same engine as feequote but with no action deny-list, no
        // admission cap, the caller's literal feeOutputs (no probe injection), and the full
        // block watchdog as timeout. That unrestricted surface (VM actions on demand) is why
        // it stays regtest-gated (see ENABLE_DRYRUN) even though the default feequote now
        // dry-runs publicly. Never persists.
        // Body: { action, params, source, feeOutputs? }. The response reports protocol cost
        // as xchainFee and any separately burned controller gas as guardGasFee.
        async feequotedryrun({action, params, source, feeOutputs}){
            if(!action || typeof action !== 'string')
                return { error: 'action is required' };
            let paramsError = invalidQuoteParams(params);
            if(paramsError) return paramsError;
            let parsedSource = quoteSource(source);
            if(parsedSource.error) return parsedSource;
            if(!indexer.indexerDb || !indexer.actions)
                return indexerNotReady('indexer not ready');
            try {
                return await indexer.actions.computeFeeQuoteDryRun({
                    action, params, source: parsedSource.value, feeOutputs
                });
            } catch (err) {
                getLogger().error('feequotedryrun error:', err);
                return { error: 'dry-run failed: ' + ((err && err.message) ? err.message : String(err)) };
            }
        },
    };
}

module.exports = { buildFeesRpc };
