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
 * XChain Indexer - Actions class: raw dry-run and fee schedule views
 *
 * computeFeeQuoteDryRun (the regtest-only `feequotedryrun` RPC) and getFeeSchedule (the
 * public fee schedule), mixed into Actions.prototype by actions/index.js. Both are
 * read-only: the dry-run always rolls back and the schedule only reads.
 *
 ********************************************************************/

const { maxPriceAgeSecondsAt } = require('../../utility/price_age/oracle_price_age.js');
const { isUsableFeeDestination } = require('../../config/fee_destination.js');
const xchainFeeLane = require('../../consensus/xchain_fee_lane.js');
const contractCoinFee = require('../../consensus/contract_coin_fee.js');
const { feeNoticeHeight } = require('./preflight_fee_lane.js');
const { normalizeQuoteRequest, nonCanonicalActionAnswer, rawRequestWire, isIncompleteDryRun,
        payloadUnjudgedFields } = require('./quote_answers.js');

// Which database the fee schedule's price read came out of. Resolved exactly the way
// util.getFeeOraclePrices resolves it, so the disclosure cannot drift from the
// read it describes.
//
// This exists because the resolution is INVISIBLE from outside the process and is
// decided by one env var on the indexer alone. Set HUB_DB_NAME here and every price
// lookup moves to the hub DB; anything off-box that seeds prices (the e2e fixtures)
// keeps writing wherever ITS own env points, and the only symptom is every priced
// action failing `no current oracle price` with both databases looking healthy.
// Disclosing the resolved source lets a caller follow the indexer instead of
// modelling it.
//
// The NAME is withheld on mainnet, where this is a public read surface and an
// internal database name is not the client's business; the boolean is the part a
// client needs (single-host node vs hub-backed one) and is always disclosed.
function feePriceSource(actions){
    let priceDb = (actions.indexerDb && actions.indexerDb.indexer && actions.indexerDb.indexer.hubDb)
        ? actions.indexerDb.indexer.hubDb
        : actions.indexerDb;
    let mainnet = String(actions.config['NETWORK'] || '').toLowerCase() === 'mainnet';
    return {
        hubDb:    !!(priceDb && priceDb !== actions.indexerDb),
        database: (!mainnet && priceDb && priceDb.dbName) ? priceDb.dbName : null
    };
}

// True when a protocol fee may be paid from an XCHAIN balance at this height, by the same rule
// detectFeePaymentMode applies to a transaction without a native fee output.
async function xchainFeeOpen(actions, quoteDb, blockIndex){
    let data = { BLOCK_INDEX: blockIndex, TX_OUTPUTS: [] };
    if(xchainFeeLane.mirrors(actions.config, data) || contractCoinFee.active(actions.config, data)){
        let token = await quoteDb.getTokenInfo(actions.config['GAS'], blockIndex, null, { supply: false });
        if(!token && contractCoinFee.active(actions.config, data)) return false;
        xchainFeeLane.noteFeeToken(actions.config, data, token);
    }
    return actions.util.detectFeePaymentMode(data, null, data['TX_OUTPUTS']) === 'xchain';
}

module.exports = {

    // Raw fee/validity dry-run (the regtest-only `feequotedryrun` JSON-RPC). Same engine as the
    // public feequote (dryRunAction) but with NO deny-list, NO admission cap, the caller's
    // literal `feeOutputs` (no probe injection: absent outputs exercise the BTC xchain-balance
    // fallback / LTC-DOGE mandatory-native rejection exactly as a real broadcast would), and
    // the full block watchdog as its timeout. That unrestricted surface (VM actions on demand,
    // attacker-shaped outputs) is why it stays OPT-IN: the RPC is unregistered unless
    // INDEXER_NETWORK=regtest AND INDEXER_ENABLE_DRYRUN is set (api.js ENABLE_DRYRUN), and is
    // API-key-gated when a key is configured. The 06-18 trial's AUTO_INCREMENT concern is
    // resolved (block hashes cover canonical strings; in-transaction index ids are dense-
    // explicit and roll back), so the gate is about compute, not consensus.
    //
    // Normalize for classification and routing while preserving literal wires for handlers that
    // inspect TX_DATA. Refuse spellings the decoder would never dispatch.
    async computeFeeQuoteDryRun({ action, params, source, feeOutputs }){
        let rawAction = action, rawParams = params;
        ({ action, params } = normalizeQuoteRequest(this.actionAliases, action, params));
        let rawData = rawRequestWire(action, rawAction, rawParams);

        let coin           = this.config['COIN'];
        let feeDestination = this.config['ADDRESS'] ? this.config['ADDRESS']['FEE_DESTINATION'] : null;
        let nativeEnabled  = isUsableFeeDestination(feeDestination);
        let base = { supported: true, dryRun: true, action, coin, feeDestination };
        let spellingRefusal = nonCanonicalActionAnswer(base, this.actionAliases, rawAction, action);
        if(spellingRefusal) return spellingRefusal;

        let run = await this.dryRunAction({
            action, params, source, feeOutputs, rawData,
            probeFeeDestination: null,
            timeoutMs: this.config['BLOCK_PROCESS_TIMEOUT'],
            label: 'feequotedryrun ' + (action || '')
        });

        if(isIncompleteDryRun(run))
            return {
                supported: true, dryRun: true, action, coin, feeDestination,
                blockIndex: run.blockIndex, blockTime: run.blockTime,
                valid: null, noVerdict: true, retryable: true, status: null,
                error: 'dry-run produced no verdict (the dry-run did not finish: ' + run.error + '); retry shortly',
                xchainFee: null, guardGasFee: null, requiredFeeNative: null, requiredFeeSatsExact: null,
                feeSupported: false
            };

        let valid  = (run.status === 'valid');
        let result = {
            supported:      true,
            dryRun:         true,
            action:         action,
            coin:           coin,
            feeDestination: feeDestination,
            blockIndex:     run.blockIndex,
            blockTime:      run.blockTime,
            valid:          valid,
            status:         run.status,
            error:          valid ? null : (run.error || run.status || 'dry-run produced no status'),
            xchainFee:      (run.xchainFee == null) ? null : this.util.bcformat(this.util.bcnum(run.xchainFee), 8),
            guardGasFee:    (run.guardGasFee == null) ? null : this.util.bcformat(this.util.bcnum(run.guardGasFee), 8),
            requiredFeeNative: null,
            requiredFeeSatsExact: null,
            feeSupported:   false
        };

        Object.assign(result, payloadUnjudgedFields(action, run.status));
        if(run.subCommands) result.subCommands = run.subCommands;
        if(run.legs) result.legs = run.legs;

        // Explain early contract price refusals without changing the handler's verdict.
        let contractCall = action === 'EXECUTE' || action === 'DEPLOY' ||
            (action === 'BATCH' && Array.isArray(run.subCommands) && run.subCommands.some(sub =>
                sub.action === 'EXECUTE' && String(sub.status).includes('no current oracle price')));
        let priceError = contractCoinFee.missingPriceError(this.config, run.blockIndex, result.error,
            action === 'BATCH' ? 'EXECUTE share of the protocol fee' : undefined);
        if(contractCall && priceError !== result.error && !await this.gasTokenPresent(run.blockIndex, null))
            result.error = priceError;

        // Native-fee sizing for the extracted fee, merged without letting a pricing failure
        // (missing/stale oracle) overwrite the handler's validity verdict: on this raw surface
        // the handler verdict is the headline and sizing is best-effort.
        // A null fee is a withheld BATCH figure (dryRunOutcome), and pricing it would size zero.
        if(valid && nativeEnabled && run.xchainFee != null){
            // Carry blockTime: it is what priceFeeQuote anchors the whole price read on (round
            // selection, staleness, flag-day gate). Without it this raw surface would silently
            // fall back to wall clock and quote off a different price set than the chain.
            let priced = await this.priceFeeQuote(
                { blockIndex: run.blockIndex, blockTime: run.blockTime },
                run.xchainFee, undefined, run.nativeFeeLegs);
            if(priced.valid !== false){
                result.feeSupported      = true;
                result.oracleRound       = priced.oracleRound;
                result.xchainUsdPrice    = priced.xchainUsdPrice;
                result.coinUsdPrice      = priced.coinUsdPrice;
                result.expectedNative    = priced.expectedNative;
                result.minAcceptable     = priced.minAcceptable;
                result.maxAcceptable     = priced.maxAcceptable;
                result.requiredFeeNative = priced.requiredFeeNative;
                result.requiredFeeSats   = priced.requiredFeeSats;
                result.requiredFeeSatsExact = priced.requiredFeeSatsExact;
            } else {
                result.feeError = priced.error;
            }
        }

        return result;
    },

    // Read-only fee schedule + current oracle prices for native-coin fee payment. Lets a client
    // display the gas schedule / tolerance band and do a rough native-fee estimate before issuing
    // a per-action computeFeeQuote. Surfaced publicly via the explorer's /{COIN}/api/feeschedule
    // proxy. Never persists.
    async getFeeSchedule(){
        let coin           = this.config['COIN'];
        let feeDestination = this.config['ADDRESS'] ? this.config['ADDRESS']['FEE_DESTINATION'] : null;
        let enabled        = isUsableFeeDestination(feeDestination);
        let quoteDb        = this.indexerDb.apiView();
        let blockIndex     = await quoteDb.getLatestBlockIndex();
        let maxPriceAgeSeconds = maxPriceAgeSecondsAt(
            this.config, this.config['NETWORK'], coin, blockIndex);
        let blockTime      = await quoteDb.getBlockTime(blockIndex);

        // Current oracle prices (best-effort; a missing/stale feed doesn't fail the schedule call;
        // prices.available=false tells the client native fees can't be priced right now).
        // Anchored on the tip block's time for the same reason priceFeeQuote is: this
        // view exists to predict what the chain will charge, so it has to read the prices the
        // chain reads, not the ones the operator's clock happens to agree with.
        let chainTime = Number(blockTime);
        let refTime   = Number.isFinite(chainTime) ? chainTime : Math.floor(Date.now() / 1000);
        let prices    = await this.util.getFeeOraclePrices(quoteDb, coin, blockIndex, refTime, maxPriceAgeSeconds);
        let priceSource = feePriceSource(this);

        let priceInfo = prices.error
            ? { available: false, error: prices.error }
            : {
                available:   true,
                xchainUsd:   this.util.bcformat(prices.xchainUsdPrice, 8),
                coinUsd:     this.util.bcformat(prices.coinUsdPrice, 8),
                oracleRound: prices.oracleRound
              };

        // Which ways to pay are open at the tip, so a client asks here instead of knowing the coin
        let xchainFee = await xchainFeeOpen(this, quoteDb, blockIndex);

        return {
            coin:               coin,
            network:            this.config['NETWORK'],
            nativeFeeEnabled:   enabled,
            xchainFeeAccepted:  xchainFee,
            xchainFeeStartHeight: xchainFeeLane.startHeight(this.config),
            contractCoinFeeStartHeight: contractCoinFee.startHeight(this.config),
            // The first tip at which a pre-flight that names no way to pay is refused
            feeModeRequiredHeight: feeNoticeHeight(this.config),
            feeModes:           (enabled ? ['native'] : []).concat(xchainFee ? ['xchain'] : []),
            feeDestination:     enabled ? feeDestination : null,
            gasPrice:           this.config['GAS_PRICE'] || null,
            gasSchedule:        this.config['GAS_SCHEDULE'] || null,
            toleranceMin:       this.config['FEE_TOLERANCE_MIN'] || '0.95',
            toleranceMax:       this.config['FEE_TOLERANCE_MAX'] || '1.10',
            maxPriceAgeSeconds: maxPriceAgeSeconds,
            blockIndex:         blockIndex,
            // The instant the price read above was judged against, so a client can tell a stale
            // feed from an indexer whose tip is behind.
            blockTime:          blockTime,
            prices:             priceInfo,
            // See above: where price_snapshots / oracle_prices were actually read from.
            priceSource:        priceSource
        };
    }
};
