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
 * XChain Indexer - Actions class: native-coin fee pricing
 *
 * priceFeeQuote, nativeFeeMandatory, decodeDeployCodeBytes and staticProtocolFee, mixed
 * into Actions.prototype by actions/index.js. Pricing and the gas-schedule fee for
 * DEPLOY/EXECUTE; the DEPLOY load-budget check runs no handler and holds no transaction mutex.
 *
 ********************************************************************/

const deploy = require('../deploy/index.js');
const DeployChunk = require('../deploy/deploy_chunk.js');
const gateRegistry = require('../../consensus/gate_registry');
const contractCoinFee = require('../../consensus/contract_coin_fee.js');
const { DEPLOY_CHUNK_GROUP_HARDENING_GATE } = require('../deploy/constants.js');
const { maxPriceAgeSecondsAt } = require('../../utility/price_age/oracle_price_age.js');
const { usableFeeDestination } = require('../../config/fee_destination.js');
const { executeNativeMeteredGasActive } = require('../execute/native_metered_gas.js');
const { contractGasCeilingAt, constructorBudgetActive, constructorQuoteAmounts } =
    require('../execute/native_metered_gas.js');
const { quotedDeployLoadError } = require('../contract_load_budget.js');
const { assertQuoteActive } = require('./dry_run_vm.js');

const DEPLOY_SOURCE_PRICE_GATE =
    'vm_allocation_meter_activation.VM_ALLOCATION_METER_ACTIVATION';

// Use the vendored VM's pure source pricer. Requiring it lazily preserves the indexer's
// explicit VM-unavailable boot error while keeping quotes byte-identical to execution.
function quotedDeploySourceGas(actions, code, ruleBlockIndex){
    if(!gateRegistry.activeAt(DEPLOY_SOURCE_PRICE_GATE, actions.config['NETWORK'],
        actions.config['COIN'], Number(ruleBlockIndex), null))
        return 0;
    return require('xchain-vm/src/metering/source_price.js').sourceGas(code);
}

// The zero-fee answer priceFeeQuote returns when there is no protocol fee to price.
function zeroFeeQuote(base){
    return Object.assign(base, {
        valid: true, error: null, oracleRound: 0,
        requiredFeeNative: '0.00000000', requiredFeeSats: 0, requiredFeeSatsExact: '0',
        expectedNative: '0.00000000', minAcceptable: '0.00000000', maxAcceptable: '0.00000000'
    });
}

// A non-BATCH multi-leg AIRDROP past its tally gate pays every leg from ONE output through an
// action NATIVE_FEE_LEDGER: each leg in order judges what earlier legs left against its OWN
// band, then drains at most its expected fee (validateNativeCoinFee, drawNativeFeeOutput). One
// band over the summed fee applies the tolerance once and passes outputs a later leg refuses,
// so the quote replays that draw. The 1-based leg the chain refuses first, or 0.
function firstRefusedLeg(util, paidCoin, legBands){
    let consumed = '0';
    for(let i = 0; i < legBands.length; i++){
        let band = legBands[i];
        let available = util.bcsub(paidCoin, consumed, 8);
        if(util.bclte(available, 0) || util.bclt(available, band.minAcceptable)) return i + 1;
        let attributed = util.bclt(available, band.expectedNative) ? available : band.expectedNative;
        consumed = util.bcformat(util.bcadd(consumed, attributed, 8), 8);
    }
    return 0;
}

// Floor a positive fee's payable minimum at one satoshi because the chain refuses a
// zero-value fee output even when the computed tolerance minimum rounds to zero.
function chainPayableMinimum(util, minAcceptable){
    return util.bcgt(minAcceptable, 0) ? minAcceptable : '0.00000001';
}

// The least output every leg of that draw accepts: the most, over legs, of what the legs before
// it drain (accumulated as the ledger does) plus its own minimum. The chain refuses an emptied
// output outright, so a leg whose minimum rounds to zero still needs one satoshi left.
function inOrderMinimum(util, legBands){
    let consumed = '0', minimum = util.bcnum(0);
    for(let band of legBands){
        let floor = chainPayableMinimum(util, band.minAcceptable);
        let legMinimum = util.bcadd(consumed, floor, 8);
        if(util.bcgt(legMinimum, minimum)) minimum = legMinimum;
        consumed = util.bcformat(util.bcadd(consumed, band.expectedNative, 8), 8);
    }
    return minimum;
}

// The bands of the AIRDROP legs the probe disclosed that owe a fee, or null when fewer than two
// do: a zero-fee leg draws nothing on chain, and a single charged leg is the summed band itself.
function chargedLegBands(util, nativeFeeLegs, bandOf){
    if(!Array.isArray(nativeFeeLegs)) return null;
    let bands = nativeFeeLegs.filter((fee) => util.bcgt(fee, 0)).map(bandOf);
    return bands.length > 1 ? bands : null;
}

// If the caller supplied a proposed output, judge it against the SAME lower-bound rule the
// on-chain validator enforces: below min for one band, the in-order draw for charged AIRDROP
// legs. Also returns minAcceptable, the least output that rule accepts.
function judgeFeeOutput(util, feeOutputSats, band, legBands){
    let minAcceptable = legBands
        ? inOrderMinimum(util, legBands)
        : chainPayableMinimum(util, band.minAcceptable);
    let valid = true, error = null;
    if(feeOutputSats !== undefined && feeOutputSats !== null && String(feeOutputSats) !== ''){
        let paidCoin = util.bcdiv(util.bcnum(feeOutputSats), 100000000, 8);
        let refusedLeg = legBands ? firstRefusedLeg(util, paidCoin, legBands) : 0;
        if(legBands ? refusedLeg : util.bclt(paidCoin, minAcceptable)){
            valid = false;
            error = 'native fee output too small (provided: ' + util.bcformat(paidCoin, 8) +
                    ', min: ' + util.bcformat(minAcceptable, 8) +
                    (refusedLeg ? ', AIRDROP leg ' + refusedLeg + ' of ' + legBands.length + ' refused' : '') + ')';
        }
    }
    return { valid, error, minAcceptable };
}

// The recommended output: the summed band's expected fee, raised to the payable minimum when a
// dust fee rounds below one satoshi or per-leg rounding lifts a multi-leg minimum above it.
function recommendedOutput(util, band, minAcceptable){
    let native = util.bclt(band.expectedNative, minAcceptable) ? minAcceptable : band.expectedNative;
    return { native: util.bcformat(native, 8), satsExact: util.bcformat(util.bcmul(native, 100000000, 0), 0) };
}

module.exports = {

    // Price an XCHAIN-denominated fee in the native coin via current oracle prices, and
    // (optionally) judge a proposed fee-output amount against the same lower-bound rule the
    // on-chain validator enforces (judgeFeeOutput). `nativeFeeLegs` (optional) is the dry run's
    // ordered charged-leg disclosure for an AIRDROP or mandatory-native BATCH. Pure pricing,
    // shared by computeFeeQuote and
    // computeFeeQuoteDryRun; extends and returns `base`.
    async priceFeeQuote(base, xchainFeeRaw, feeOutputSats, nativeFeeLegs){
        let coin         = this.config['COIN'];
        let toleranceMin = this.util.bcnum(this.config['FEE_TOLERANCE_MIN'] || '0.95');
        let toleranceMax = this.util.bcnum(this.config['FEE_TOLERANCE_MAX'] || '1.10');

        let xchainFee  = this.util.bcnum(xchainFeeRaw == null ? '0' : xchainFeeRaw);
        base.xchainFee = this.util.bcformat(xchainFee, 8);

        // No protocol fee => nothing to pay in native coin.
        if(this.util.bclte(xchainFee, 0)){
            return zeroFeeQuote(base);
        }

        // Value it in native coin via current oracle prices (shared with validateNativeCoinFee).
        let quoteDb            = this.indexerDb.apiView();
        let blockIndex         = (base.blockIndex !== undefined && base.blockIndex !== null)
                               ? base.blockIndex : await quoteDb.getLatestBlockIndex();
        let maxPriceAgeSeconds = maxPriceAgeSecondsAt(
            this.config, this.config['NETWORK'], coin, blockIndex);
        // Anchor the WHOLE price read (round selection, staleness, flag-day gate) on the
        // quoted block's own time, because that is the single quantity the on-chain check uses
        // (validateNativeCoinFee passes BLOCK_TIME). A pre-flight anchored on the operator's wall
        // clock answers a different question from the chain and disagrees with it in both
        // directions: it calls a pair stale during a reference-chain block drought that the chain
        // would price off the round the next block carries, and on any venue whose chain clock
        // runs ahead of real time the non-BTC time-keyed selection (block_timestamp <= refTime)
        // excludes every round the chain can see, leaving LTC/DOGE quotes structurally dead.
        // Wall clock is the fallback only when the quote carries no usable block time at all.
        let chainTime          = Number(base.blockTime);
        let refTime            = Number.isFinite(chainTime) ? chainTime : Math.floor(Date.now() / 1000);
        let prices = await this.util.getFeeOraclePrices(quoteDb, coin, blockIndex, refTime, maxPriceAgeSeconds);
        if(prices.error)
            return Object.assign(base, { valid: false, error: prices.error });

        let bandOf = (fee) => this.util.computeNativeFeeBand(fee, prices.xchainUsdPrice, prices.coinUsdPrice, toleranceMin, toleranceMax);
        let band = bandOf(xchainFee);
        let { valid, error, minAcceptable } = judgeFeeOutput(this.util, feeOutputSats, band,
            chargedLegBands(this.util, nativeFeeLegs, bandOf));
        // Satoshi rounding is dwarfed by the tolerance band, so plain 8-dp formatting is safe.
        let required = recommendedOutput(this.util, band, minAcceptable);

        return Object.assign(base, {
            valid:             valid,
            error:             error,
            oracleRound:       prices.oracleRound,
            xchainUsdPrice:    this.util.bcformat(prices.xchainUsdPrice, 8),
            coinUsdPrice:      this.util.bcformat(prices.coinUsdPrice, 8),
            expectedNative:    this.util.bcformat(band.expectedNative, 8),
            minAcceptable:     this.util.bcformat(minAcceptable, 8),
            maxAcceptable:     this.util.bcformat(band.maxAcceptable, 8),
            requiredFeeNative: required.native,
            requiredFeeSats:   Number(required.satsExact),
            requiredFeeSatsExact: required.satsExact
        });
    },

    // True on every chain but BTC: there a fee quote prices the coin output, at every height. Below
    // the all-chains activation it is also the runtime rule in utility.detectFeePaymentMode, which
    // test/unit/fees/fee_quote.test/native_fee_mode_parity.test.js pins. From that height a
    // transaction without the output pays in XCHAIN, and preflight_fee_lane.js answers silence.
    // Quote side only: nothing consensus-bearing reads this.
    nativeFeeMandatory(){
        if(!usableFeeDestination(this.config)) return false;
        return this.config['COIN'] !== 'BTC';
    },

    // Probe the GAS token through the committed, resolve-only API view.
    // Avoid changing the block loop's shared flag from this unlocked public path.
    async gasTokenPresent(blockIndex, actionIndex){
        return !!(await this.indexerDb.apiView().getTokenInfo(
            this.config['GAS'], blockIndex, actionIndex, { supply: false }));
    },

    // Decode a DEPLOY's inline CODE_ENCODING to its UTF-8 source byte count, byte-identically to
    // deploy.js (same DEPLOY_BASE64_CODE flag-day gate, same canonical-base64 round-trip, same
    // lenient pre-activation hex). Only the SIZE is wanted, but the decode has to match exactly:
    // codeBytes is multiplied by VM_DEPLOY_PER_BYTE, and code is priced by the VM source meter,
    // so a decode that differs from the handler's
    // would quote a fee the chain does not accept. Returns { bytes, code } or { error } with the
    // handler's own verbatim reject string.
    async decodeDeployCodeBytes(encoded, blockIndex){
        if(this.util.isNull(encoded))
            return { error: 'invalid: CODE_ENCODING (required)' };
        // Bound the decode before doing it: this runs on an unauthenticated endpoint, and no
        // encoding of a legal contract is longer than hex's 2x of MAX_CODE_SIZE. Anything past
        // that is over the size cap whatever it decodes to, so reject it without the work.
        if(String(encoded).length > deploy.MAX_CODE_SIZE * 2)
            return { error: 'invalid: CODE_ENCODING (exceeds max size)' };
        let code = '';
        if(await this.protocolChanges.isEnabled('DEPLOY_BASE64_CODE', blockIndex)){
            try {
                let b64 = String(encoded);
                code = Buffer.from(b64, 'base64').toString('utf8');
                // Buffer.from is lenient; round-trip so non-canonical base64 rejects here the
                // same way it will on-chain instead of being quoted a fee it would forfeit.
                if(Buffer.from(code, 'utf8').toString('base64') !== b64)
                    return { error: 'invalid: CODE_ENCODING (base64 decode failed)' };
            } catch(e){
                return { error: 'invalid: CODE_ENCODING (base64 decode failed)' };
            }
        } else {
            try {
                code = Buffer.from(String(encoded), 'hex').toString('utf8');
            } catch(e){
                return { error: 'invalid: CODE_ENCODING (hex decode failed)' };
            }
        }
        let bytes = Buffer.byteLength(code, 'utf8');
        if(bytes > deploy.MAX_CODE_SIZE)
            return { error: 'invalid: CODE_ENCODING (exceeds max size)' };
        return { bytes: bytes, code: code };
    },

    // Gas-schedule-only price for a FEE_QUOTE_STATIC action: the XCHAIN-denominated
    // protocol fee the handler stages BEFORE it enters the VM, which is the amount
    // validateNativeCoinFee checks the native output against. Selects the handler's own
    // gas-cost family per DEPLOY format version, then prices it through util.vmGasCost:
    //   v0/v1 inline   - DEPLOY_INLINE  over decoded code bytes (deploy.js)
    //   v2/v3 chunked  - DEPLOY_CHUNKED; GAS payers add decoded bytes after activation
    //   v4 carrier     - DEPLOY_CARRIER over the carried CODE_PART slice (deploy_chunk.js)
    //   EXECUTE        - EXECUTE base before its native-metered height gate. From the gate
    //                    the fee depends on gas used, so this returns null (no static price)
    //                    and only the API-key-gated feequoteexact prices it from a dry run.
    // The arithmetic itself is NOT reproduced here: it is the single util.vmGasCost each of
    // those handlers calls, so a term added to one is added to this quote too.
    // Returns { gasCost, xchainFee }, { error } for an input the handler would reject outright,
    // or null when the action has no statically knowable fee. `skipLoadProbe` prices a DEPLOY
    // without loading its module, for a caller that must not reach the VM.
    async staticProtocolFee(action, params, blockIndex, source, feeMode = 'xchain', ruleLookahead = 0,
                            blockTime = 0, cancellation, skipLoadProbe = false, quoteBlockIndex = blockIndex){
        let schedule = this.config['GAS_SCHEDULE'] || {};
        let gasCost  = null;
        let sourceGas = 0;
        let deployFormat = null;
        let loadCode = null;
        let xchainChunkByteGas = 0;
        let ruleBlockIndex = Number(blockIndex) + Math.max(0, Number(ruleLookahead) || 0);
        let constructorRuleLookahead = false;

        if(action === 'EXECUTE'){
            // A base-only price underfunds a metered EXECUTE, which keeps the fee when it runs out of gas.
            if(executeNativeMeteredGasActive(this, blockIndex)) return null;
            gasCost = this.util.vmGasCost(schedule, 'EXECUTE', 0);
        } else if(action === 'DEPLOY'){
            let format = deployFormat = this.util.getFormatVersion(params[0]);
            if(format === 0 || format === 1){
                let decoded = await this.decodeDeployCodeBytes(params[1], blockIndex);
                assertQuoteActive(cancellation);
                if(decoded.error) return { error: decoded.error };
                gasCost = this.util.vmGasCost(schedule, 'DEPLOY_INLINE', decoded.bytes);
                loadCode = decoded.code;
                sourceGas = quotedDeploySourceGas(this, decoded.code, ruleBlockIndex);
                gasCost += sourceGas;
            } else if(format === 2 || format === 3){
                gasCost = this.util.vmGasCost(schedule, 'DEPLOY_CHUNKED', 0);
                let hardenChunkGroup = gateRegistry.activeAt(DEPLOY_CHUNK_GROUP_HARDENING_GATE,
                    this.config['NETWORK'], this.config['COIN'], Number(blockIndex), null);
                let sourcePriceActive = gateRegistry.activeAt(DEPLOY_SOURCE_PRICE_GATE,
                    this.config['NETWORK'], this.config['COIN'], ruleBlockIndex, null);
                // Hardened groups need one assembly read to disclose their XCHAIN byte charge.
                // Before source pricing, keep the native quote's historical admission verdict.
                if(sourcePriceActive || hardenChunkGroup){
                    const preserveLegacyNative = feeMode === 'native' && !sourcePriceActive;
                    if(this.util.isNull(source)){
                        if(!preserveLegacyNative) return null;
                    } else {
                        const chunkStore = new DeployChunk({ indexerDb: this.indexerDb.apiView() });
                        const assembly = await chunkStore.assembleCode(
                            source, params[1], Number.MAX_SAFE_INTEGER);
                        assertQuoteActive(cancellation);
                        if(assembly.error && !assembly.incomplete){
                            if(!preserveLegacyNative) return { error: assembly.error };
                        }
                        if(!assembly.incomplete){
                            const bytes = Buffer.byteLength(assembly.code, 'utf8');
                            if(bytes > deploy.MAX_CODE_SIZE){
                                if(!preserveLegacyNative)
                                    return { error: 'invalid: CODE_ENCODING (exceeds max size)' };
                            } else if(!assembly.error){
                                if(sourcePriceActive || feeMode !== 'native') loadCode = assembly.code;
                                if(hardenChunkGroup){
                                    xchainChunkByteGas = this.util.vmGasCost(
                                        schedule, 'DEPLOY_CARRIER', bytes);
                                    if(feeMode !== 'native') gasCost += xchainChunkByteGas;
                                }
                                sourceGas = quotedDeploySourceGas(
                                    this, assembly.code, ruleBlockIndex);
                                gasCost += sourceGas;
                            }
                        }
                    }
                }
            } else if(format === 4){
                // The carrier is billed on the base64 slice as carried, not on decoded bytes.
                gasCost = this.util.vmGasCost(schedule, 'DEPLOY_CARRIER',
                    Buffer.byteLength(String(params[4] == null ? '' : params[4]), 'utf8'));
            } else {
                return { error: 'invalid: VERSION (unknown)' };
            }
        }

        if(gasCost === null || !Number.isFinite(Number(gasCost)))
            return null;
        if(loadCode !== null && !skipLoadProbe){
            let loadError = await quotedDeployLoadError(
                this, loadCode, ruleBlockIndex, blockTime, cancellation);
            assertQuoteActive(cancellation);
            if(loadError) return { error: loadError };
        }
        let priced = action === 'DEPLOY' ? { sourceGas: sourceGas } : {};
        let gasTokenPresent = await this.gasTokenPresent(blockIndex, null);
        assertQuoteActive(cancellation);
        if(!gasTokenPresent && !contractCoinFee.quoteDue(this.config, quoteBlockIndex))
            return Object.assign(priced, { gasCost: 0, xchainFee: '0.00000000', gasTokenAbsent: true });
        if(!gasTokenPresent) priced.contractCoinFeeStartHeight = contractCoinFee.startHeight(this.config);
        // The displayed XCHAIN total uses the same lookahead as the native amount because
        // a transaction quoted now can confirm after the source-price rule starts.
        let xchainSettlementGasCost = gasCost +
            (feeMode === 'native' ? xchainChunkByteGas : 0);
        // The bounded load probe does not use the manifest it reads to learn whether
        // initialize exists. Existing fields remain the least base-and-source
        // payment; these conditional constructor fields let every DEPLOY caller cover a
        // zero-argument constructor too, while a constructor-less deploy still pays only
        // the least amount on chain.
        if(action === 'DEPLOY' && deployFormat >= 0 && deployFormat <= 3 &&
           constructorBudgetActive(this, ruleBlockIndex)){
            constructorRuleLookahead = ruleBlockIndex > Number(blockIndex) &&
                !constructorBudgetActive(this, blockIndex);
            Object.assign(priced, constructorQuoteAmounts(this.util, {
                leastGas: gasCost,
                chosenGas: params[2],
                ceilingGas: contractGasCeilingAt(this.config, ruleBlockIndex),
                gasPrice: this.config['GAS_PRICE'],
            }));
            if(xchainSettlementGasCost !== gasCost)
                priced.xchainSettlement = constructorQuoteAmounts(this.util, {
                    leastGas: xchainSettlementGasCost,
                    chosenGas: params[2],
                    ceilingGas: contractGasCeilingAt(this.config, ruleBlockIndex),
                    gasPrice: this.config['GAS_PRICE'],
                });
            if(constructorRuleLookahead) priced.constructorRuleLookahead = true;
        }
        if(xchainSettlementGasCost !== gasCost){
            priced.xchainSettlement = Object.assign(priced.xchainSettlement || {}, {
                gasCost: xchainSettlementGasCost,
                xchainFee: this.util.bcmul(
                    xchainSettlementGasCost, this.config['GAS_PRICE'], 8),
            });
        }
        return Object.assign(priced,
            { gasCost: gasCost, xchainFee: this.util.bcmul(gasCost, this.config['GAS_PRICE'], 8) });
    }
};
