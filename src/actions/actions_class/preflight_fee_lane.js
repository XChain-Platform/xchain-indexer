/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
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
 * How a pre-flight settles the protocol fee where XCHAIN and the coin can both pay it.
 *
 * Off BTC, from the all-chains height, a transaction without a fee output is charged in XCHAIN.
 * A caller that says neither how it pays nor which outputs it has is therefore told the charge
 * as a refusal, never as a plain valid. Silence is refused about an hour of blocks early, because
 * a transaction signed then can confirm at the height. On BTC and before that nothing here applies.
 *
 * Advice only: no block is judged by anything in this file.
 *
 ********************************************************************/

'use strict';

const xchainFeeLane = require('../../consensus/xchain_fee_lane.js');
const contractCoinFee = require('../../consensus/contract_coin_fee.js');
const { resolvePreflightFeeMode, batchStagedXchainFee } = require('./quote_answers.js');
const { drawFeeOutputs } = require('./preflight_fee_draw.js');

const FEE_SHORTAGE = 'invalid: insufficient funds (FEE)';
// The chain's refusals for lack of XCHAIN: per action, and for a BATCH that can afford nothing
const SHORTAGES = new Set([FEE_SHORTAGE, 'invalid: GAS (insufficient)']);

// The actions whose handler can charge the protocol fee, and the two that charge contract gas.
const FEE_ACTIONS = new Set(['AIRDROP', 'BET', 'CALLBACK', 'DISPENSER', 'DIVIDEND', 'ISSUE', 'LIST',
    'ORDER', 'SWAP', 'SWEEP', 'XBRIDGE']);
const GAS_ACTIONS = new Set(['DEPLOY', 'EXECUTE']);

/**
 * The first tip at which the pre-flight wants to be told how the fee is paid.
 * @returns {number|null} null on the chain XCHAIN comes from, and while no start height is set.
 */
function feeNoticeHeight(config){
    let start = xchainFeeLane.startHeight(config);
    if(start === null || !xchainFeeLane.mirrors(config, { BLOCK_INDEX: start })) return null;
    return contractCoinFee.noticeHeight(config, start);
}

// 'open' where XCHAIN pays at this tip, 'notice' in the blocks just before, 'closed' elsewhere.
function lanePhase(actions, probeDest, blockIndex){
    if(xchainFeeLane.mirrors(actions.config, { BLOCK_INDEX: blockIndex })) return 'open';
    let notice = feeNoticeHeight(actions.config);
    return (probeDest && notice !== null && Number(blockIndex) >= notice) ? 'notice' : 'closed';
}

/**
 * Decides the settlement the dry-run at `blockIndex` assumes. The caller's outputs decide first,
 * as they do on chain, then its feeMode, then silence.
 * @returns {Promise<{phase: string, mode: string, unstated: boolean, outputs: ?Array, variant: string}>}
 *   `variant` separates memoized verdicts that rest on different assumptions.
 */
async function preflightFeeLane(actions, { feeMode, feeOutputs, probeDest }, blockIndex){
    let mode  = resolvePreflightFeeMode(actions, feeMode, probeDest);
    let phase = lanePhase(actions, probeDest, blockIndex);
    if(phase === 'closed')
        return { phase, mode, unstated: false, outputs: null, variant: mode };
    if(Array.isArray(feeOutputs)){
        let outputs = feeOutputs.filter((output) => output !== null && typeof output === 'object');
        mode = actions.util.detectFeePaymentMode({ BLOCK_INDEX: blockIndex }, null, outputs) === 'native' ? 'native' : 'xchain';
        return { phase, mode, unstated: false, outputs, variant: 'outputs ' + JSON.stringify(outputs) };
    }
    let stated = ['native', 'xchain'].includes(String(feeMode == null ? '' : feeMode).trim().toLowerCase());
    if(stated || !(await actions.gasTokenPresent(blockIndex, null)))
        return { phase, mode, unstated: false, outputs: null, variant: mode };
    return { phase, mode: 'xchain', unstated: true, outputs: null, variant: 'unstated ' + phase };
}

// The whole XCHAIN fee of a finished run: a BATCH and a multi-leg AIRDROP stage one per part.
// Null where a part's fee is unknown, because a controller guard kept it from being priced.
function stagedFee(actions, run, action){
    if(run.status !== 'valid') return run.xchainFee;
    let batch = batchStagedXchainFee(actions, run, action);
    if(batch){
        let unread = (run.subCommands || []).some((sub) => sub && sub.status === null && FEE_ACTIONS.has(sub.action));
        return (batch.error || unread) ? null : batch.amount;
    }
    if(!Array.isArray(run.nativeFeeLegs)) return run.xchainFee;
    return run.nativeFeeLegs.reduce((sum, leg) => actions.util.bcadd(sum, leg, 8), '0');
}

// A silent caller is owed the whole fee, also where only commands of its BATCH ran short of it.
function ranShort(lane, run){
    return SHORTAGES.has(run.status) || (lane.unstated && run.status === 'valid' &&
        (run.subCommands || []).some((sub) => sub && sub.status === FEE_SHORTAGE));
}

/**
 * Runs the dry-run for one settlement and completes its fee outside the closed phase. A run refused
 * for the fee stages none, so a second run that pays in coin reads the amount the caller is short of.
 * Before the height XCHAIN pays nothing yet, so a silent caller's fee is read from a coin-paid run.
 */
async function runPreflightLane(actions, lane, action, probeDest, dryRun){
    let early = lane.phase === 'notice';
    let probe = (lane.mode === 'native' && !lane.outputs) || (early && lane.unstated) ? probeDest : null;
    if(lane.phase === 'closed' || (early && !lane.unstated && !lane.outputs))
        return await dryRun({ probeFeeDestination: probe });
    let perCommand = action === 'BATCH' && (lane.mode === 'xchain' || lane.outputs !== null);
    let run = await dryRun({ probeFeeDestination: probe, feeOutputs: lane.outputs || undefined, batchFeeQuote: perCommand });
    if(run.error) return run;
    if(lane.mode !== 'xchain')
        return lane.outputs ? await drawFeeOutputs(actions, run, action, lane.outputs, FEE_ACTIONS) : run;
    if(!ranShort(lane, run) || !probeDest){
        run.xchainFee = stagedFee(actions, run, action);
        return run;
    }
    let sized = await dryRun({ probeFeeDestination: probeDest, batchFeeQuote: perCommand });
    if(sized.blockIndex === run.blockIndex && sized.status === 'valid')
        run.xchainFee = stagedFee(actions, sized, action);
    return run;
}

// The refusal of a silent caller. `amount` is the text for what would be taken.
function askForMode(actions, lane, amount){
    let coin  = actions.config['COIN'];
    let start = lane.phase === 'notice' ? xchainFeeLane.startHeight(actions.config) : null;
    let reason = 'invalid: FEE (' + (start === null ? '' : 'from block ' + start + ' ') + amount +
        ' is taken from the balance unless the transaction pays the fee address in ' + coin + "; ask again with feeMode " +
        (start === null ? "'xchain' or 'native')" : "'native' and pay it in " + coin + ')');
    return Object.assign({ valid: false, status: reason, error: reason, feeModeNeeded: true, feeMode: 'xchain' },
        start === null ? null : { xchainFeeStartHeight: start });
}

function feeText(actions, xchainFee, unknown){
    return xchainFee == null ? unknown : actions.util.bcformat(xchainFee, 8) + ' ' + actions.config['GAS'];
}

/**
 * Turns an answer that would let a silent caller be charged XCHAIN into a named refusal. A guard the
 * pre-flight does not enter is no reason to stay quiet: clients read guardInert as no objection, so
 * the refusal drops that flag, keeps its reason, and the guard is reported once a mode is named.
 */
function applyUnstatedFee(actions, lane, action, result){
    if(!lane.unstated){
        // Named XCHAIN is still refused by every block before the height, so only the height is added
        if(lane.phase === 'notice' && lane.mode === 'xchain') result.xchainFeeStartHeight = xchainFeeLane.startHeight(actions.config);
        return result;
    }
    if(SHORTAGES.has(result.status)) return Object.assign(result, { feeModeNeeded: true });
    if(result.guardInert)
        return FEE_ACTIONS.has(action)
            ? Object.assign(result, askForMode(actions, lane, feeText(actions, result.xchainFee, 'any XCHAIN fee')), { guardInert: false })
            : result;
    if(result.valid !== true || (result.xchainFee !== null && actions.util.bclte(result.xchainFee, 0))) return result;
    return Object.assign(result, askForMode(actions, lane, feeText(actions, result.xchainFee, 'an XCHAIN fee')));
}

// Whether a denied action can cost anything: a BATCH does when one of its commands can.
function canCost(actions, action, params){
    if(action !== 'BATCH') return GAS_ACTIONS.has(action);
    let commands = params.join('|').split(';');
    commands[0] = commands[0].split('|').slice(1).join('|');
    return commands.some((command) => {
        let name = command.split('|')[0].trim().toUpperCase();
        name = (actions.actionAliases && actions.actionAliases[name]) || name;
        return FEE_ACTIONS.has(name) || GAS_ACTIONS.has(name);
    });
}

// The fee of a DEPLOY or EXECUTE in the lane's mode, from the gas schedule and never from the VM. A constructor
// makes the total depend on the gas it uses, so only its bounds are named; metered EXECUTE and a
// BATCH have no amount before they run.
async function deniedFeeFields(actions, lane, action, params, source, blockIndex){
    let priced = GAS_ACTIONS.has(action)
        ? await actions.staticProtocolFee(action, params, Number(blockIndex) + 1, source, lane.mode, 0, 0, undefined, true)
        : null;
    let fields = { xchainFee: null, feeTick: actions.config['GAS'] };
    if(!priced || priced.error) return fields;
    if(priced.leastXchainFee === undefined)
        return Object.assign(fields, { xchainFee: actions.util.bcformat(priced.xchainFee, 8) });
    return Object.assign(fields, { leastXchainFee: actions.util.bcformat(priced.leastXchainFee, 8),
        constructorLimitXchainFee: actions.util.bcformat(priced.constructorLimitXchainFee, 8) });
}

// Name a coin-only contract fee before signing, including the notice window.
async function nameCoinOnlyFee(actions, refusal, request, blockIndex){
    // Leave a BATCH without a contract command to its existing fee rule.
    if(request.action === 'BATCH' && !request.params.join('|').split(';').some((command, index) => {
        let parts = command.split('|');
        let name = String(parts[index === 0 ? 1 : 0] || '').trim().toUpperCase();
        return GAS_ACTIONS.has((actions.actionAliases && actions.actionAliases[name]) || name);
    })) return null;
    let start = contractCoinFee.startHeight(actions.config);
    // Warn early enough for a transaction to confirm at the fee height.
    if(!contractCoinFee.quoteDue(actions.config, blockIndex))
        return null;
    // Hand token holders back to the ordinary fee-mode rule immediately.
    if(await actions.gasTokenPresent(blockIndex, null)) return null;
    let { action, params, source, feeMode, feeOutputs } = request;
    let lane = { mode: 'native' };
    let pricingHeight = Math.max(Number(blockIndex) + 1, start);
    let fields = await deniedFeeFields(actions, lane, action, params, source, pricingHeight - 1);
    let coin = actions.config['COIN'];
    let amount = fields.leastXchainFee === undefined ? fields.xchainFee : fields.leastXchainFee;
    // Convert only a known fee; metered calls need the exact quote endpoint.
    if(amount !== null){
        let blockTime = await actions.indexerDb.apiView().getBlockTime(blockIndex);
        let quote = await actions.priceFeeQuote({ blockIndex, blockTime }, amount);
        if(quote.valid !== false)
            Object.assign(fields, { requiredFeeNative: quote.requiredFeeNative,
                requiredFeeSatsExact: quote.requiredFeeSatsExact });
    }
    Object.assign(fields, { feeMode: 'native', contractCoinFeeStartHeight: start });
    let statedNative = String(feeMode || '').trim().toLowerCase() === 'native';
    if(Array.isArray(feeOutputs))
        statedNative = actions.util.detectFeePaymentMode({ BLOCK_INDEX: pricingHeight }, null, feeOutputs) === 'native';
    // Keep the VM denial once the caller has explicitly selected coin payment.
    if(statedNative) return Object.assign(refusal, fields);
    let price = fields.requiredFeeNative == null ? 'a quoted protocol fee' : fields.requiredFeeNative;
    let reason = 'invalid: FEE (from block ' + start + ' pay ' + price + ' in ' + coin +
        "; XCHAIN is absent; ask again with feeMode 'native' and use feequote" +
        (action === 'EXECUTE' ? 'exact' : '') +
        (action === 'BATCH' ? '; send calls separately for feequoteexact' : '') + ')';
    let { denied: _denied, ...answer } = refusal;
    return Object.assign(answer, fields, { supported: true, valid: false, status: reason,
        error: reason, feeModeNeeded: true });
}

/**
 * Adds the fee to the answer for an action the pre-flight never runs (DEPLOY, EXECUTE, a BATCH
 * with a VM command). A silent caller gets the refusal in place of the denial, because clients read
 * a denial as no objection. Every other answer passes through unchanged.
 */
async function nameDeniedFee(actions, refusal, { action, params, source, feeMode, feeOutputs, probeDest }){
    if(refusal.denied !== true || !canCost(actions, action, params)) return refusal;
    let blockIndex = await actions.indexerDb.apiView().getLatestBlockIndex();
    let coinOnly = await nameCoinOnlyFee(actions, refusal, { action, params, source, feeMode, feeOutputs }, blockIndex);
    if(coinOnly) return coinOnly;
    let lane = await preflightFeeLane(actions, { feeMode, feeOutputs, probeDest }, blockIndex);
    if(lane.phase === 'closed' || (lane.phase === 'notice' && !lane.unstated)) return refusal;
    if(!lane.unstated && !(await actions.gasTokenPresent(blockIndex, null))) return refusal;
    let fields = await deniedFeeFields(actions, lane, action, params, source, blockIndex);
    if(!lane.unstated) return Object.assign(refusal, { feeMode: lane.mode }, fields);
    let { denied: _denied, ...answer } = refusal;
    let amount = fields.leastXchainFee === undefined
        ? feeText(actions, fields.xchainFee, 'an XCHAIN fee')
        : 'at least ' + feeText(actions, fields.leastXchainFee);
    return Object.assign(answer, { supported: true }, askForMode(actions, lane, amount), fields);
}

module.exports = { FEE_ACTIONS, feeNoticeHeight, preflightFeeLane, runPreflightLane, applyUnstatedFee, nameDeniedFee };
