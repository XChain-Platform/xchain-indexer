const gateRegistry = require('../../consensus/gate_registry');
const ownershipEscrow = require('../../consensus/ownership_escrow_gate.js');
const { tokenPolicyRejects } = require('../../consensus/order_swap_payout_policy/token_policy');

const EMPTY_ALLOW_LIST_KEY = 'empty_allow_list_denies_activation.EMPTY_ALLOW_LIST_DENIES';
const PAYOUT_POLICY_KEY = 'order_swap_payout_policy_activation.ORDER_SWAP_PAYOUT_POLICY_PER_TOKEN';
const MARKET_LIST_SOURCE_KEY = 'market_list_source_activation.MARKET_LIST_SOURCE_ACTIVATION';
const SAME_TOKEN_REFUSAL_KEY = 'same_token_offer_refusal_activation.SAME_TOKEN_OFFER_REFUSAL_ACTIVATION';
const POSITIVE_BALANCE_AMOUNTS_KEY = 'swap_positive_balance_amounts_activation.SWAP_POSITIVE_BALANCE_AMOUNTS_ACTIVATION';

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
 * SWAP_MATCH candidate selection: the token info and allow/block lists a pass
 * reads once, and the scan that takes the FIRST candidate passing both the
 * token-leg reciprocity gate and every allow/block list.
 *
 ********************************************************************/

// Installed onto Swap_Match.prototype by index.js; each method runs with `this`
// bound to the handler, exactly as the class method it was.
module.exports = {

    // Token info for both ticks and the allow/block lists every candidate is checked against
    async loadSwapLists(data, swap, swapInfo, ctx = {}){

        if(ctx.swapListsLoaded)
            return ctx;

        // Get information on the tokens involved in the swap
        let getTokenInfo = Object.prototype.hasOwnProperty.call(ctx, 'getTokenInfo')
            ? ctx.getTokenInfo
            : await this.indexerDb.getTokenInfo(swapInfo['GET_TICK'], swap['BLOCK_INDEX'], swap['ACTION_INDEX'], { supply: false });
        let giveTokenInfo = Object.prototype.hasOwnProperty.call(ctx, 'giveTokenInfo')
            ? ctx.giveTokenInfo
            : await this.indexerDb.getTokenInfo(swapInfo['GIVE_TICK'], swap['BLOCK_INDEX'], swap['ACTION_INDEX'], { supply: false });

        // List of addresses allowed or blocked from holding GET_TICK
        let getTokenAllowList  = (getTokenInfo  && !this.util.isNull(getTokenInfo['ALLOW_LIST']))  ? await this.indexerDb.getList(getTokenInfo['ALLOW_LIST'], data['BLOCK_INDEX'])  : null;
        let getTokenBlockList  = (getTokenInfo  && !this.util.isNull(getTokenInfo['BLOCK_LIST']))  ? await this.indexerDb.getList(getTokenInfo['BLOCK_LIST'], data['BLOCK_INDEX'])  : null;

        // List of addresses allowed or blocked from holding GIVE_TICK
        let giveTokenAllowList = (giveTokenInfo && !this.util.isNull(giveTokenInfo['ALLOW_LIST'])) ? await this.indexerDb.getList(giveTokenInfo['ALLOW_LIST'], data['BLOCK_INDEX']) : null;
        let giveTokenBlockList = (giveTokenInfo && !this.util.isNull(giveTokenInfo['BLOCK_LIST'])) ? await this.indexerDb.getList(giveTokenInfo['BLOCK_LIST'], data['BLOCK_INDEX']) : null;

        // List of addresses allowed or blocked from matching with this SWAP
        let swapInfoAllowList = (!this.util.isNull(swapInfo['ALLOW_LIST'])) ? await this.indexerDb.getList(swapInfo['ALLOW_LIST'], data['BLOCK_INDEX']) : null;
        let swapInfoBlockList = (!this.util.isNull(swapInfo['BLOCK_LIST'])) ? await this.indexerDb.getList(swapInfo['BLOCK_LIST'], data['BLOCK_INDEX']) : null;

        return Object.assign(ctx, { getTokenInfo, giveTokenInfo, getTokenAllowList, getTokenBlockList,
            giveTokenAllowList, giveTokenBlockList, swapInfoAllowList, swapInfoBlockList,
            swapListsLoaded: true });
    },

    // Token-leg reciprocity gate (defense-in-depth for the findSwapMatches reverse-leg
    // constraint). Scoped to the token-for-token path (all four ticks non-null); a
    // null-tick (native/other) side is left to its own routing. Settlement hardcodes
    // reciprocity (credits swapInfo.GET_TICK / matchInfo.GET_TICK), so BOTH legs must be
    // an exact tick+coin mirror: what this swap GIVES must equal what the match GETS, and
    // what it GETS must equal what the match GIVES. A non-mirrored pair would credit the
    // taker a token the maker never escrowed (a mint out of the global escrow pool).
    swapCandidateIsReciprocal(swapInfo, match){
        let bothTokenLegs = !this.util.isNull(swapInfo['GIVE_TICK']) && !this.util.isNull(swapInfo['GET_TICK']) &&
                            !this.util.isNull(match['GIVE_TICK']) && !this.util.isNull(match['GET_TICK']);
        return !(bothTokenLegs &&
               (String(swapInfo['GIVE_TICK']) !== String(match['GET_TICK'])  || String(swapInfo['GIVE_COIN']) !== String(match['GET_COIN']) ||
                String(swapInfo['GET_TICK'])  !== String(match['GIVE_TICK']) || String(swapInfo['GET_COIN'])  !== String(match['GIVE_COIN'])));
    },

    // Ownership sides deliberately store NULL amounts. Every other side must carry a
    // positive amount once the gate is active, including offers opened before activation.
    swapBalanceAmountsArePositive(offer){
        let givePositive = Number(offer['GIVE_OWNERSHIP'] || 0) === 1 ||
            this.util.bcgt(offer['GIVE_AMOUNT'], 0);
        let getPositive = Number(offer['GET_OWNERSHIP'] || 0) === 1 ||
            this.util.bcgt(offer['GET_AMOUNT'], 0);
        return givePositive && getPositive;
    },

    // Whether every allow/block list and payout policy admits this candidate; reads the
    // candidate's own lists. `ctx` carries the pass-level lists, policy flag and source flag.
    async swapCandidateAllowed(data, swapInfo, match, ctx){
        let { getTokenInfo, giveTokenInfo, getTokenAllowList, getTokenBlockList, giveTokenAllowList, giveTokenBlockList,
              swapInfoAllowList, swapInfoBlockList, perTokenPolicy, checkCounterpartySource } = ctx;

        // List of addresses allowed or blocked from matching with this matching SWAP
        let matchInfoAllowList = (!this.util.isNull(match['ALLOW_LIST'])) ? await this.indexerDb.getList(match['ALLOW_LIST'], data['BLOCK_INDEX']) : null;
        let matchInfoBlockList = (!this.util.isNull(match['BLOCK_LIST'])) ? await this.indexerDb.getList(match['BLOCK_LIST'], data['BLOCK_INDEX']) : null;

        // Deny an address when any attached allow list resolves empty after activation.
        let emptyAllowListDenies = gateRegistry.activeAt(EMPTY_ALLOW_LIST_KEY, this.config['NETWORK'], this.config['COIN'], data['BLOCK_INDEX'], null);
        // Readers turn a NULL list column into 0, and an edit can store 0 to remove
        // a list. Count only a nonzero id whose reader confirms a valid reference;
        // null membership means the validity gate rejected the stored reference.
        const attachedList = (id, list) => !this.util.isNull(id) && Number(id) !== 0 && Array.isArray(list);
        let deniedByEmptyAllowList = emptyAllowListDenies &&
            ((getTokenInfo && attachedList(getTokenInfo['ALLOW_LIST'], getTokenAllowList) && getTokenAllowList.length === 0) ||
             (giveTokenInfo && attachedList(giveTokenInfo['ALLOW_LIST'], giveTokenAllowList) && giveTokenAllowList.length === 0) ||
             (attachedList(swapInfo['ALLOW_LIST'], swapInfoAllowList) && swapInfoAllowList.length === 0) ||
             (attachedList(match['ALLOW_LIST'], matchInfoAllowList) && matchInfoAllowList.length === 0));

        // Check each payout against the policy for the token delivered there.
        return !(deniedByEmptyAllowList ||
           tokenPolicyRejects({ getTokenAllowList, getTokenBlockList, giveTokenAllowList, giveTokenBlockList },
                              swapInfo['GET_ADDRESS'], match['GET_ADDRESS'], perTokenPolicy) ||
           (swapInfoAllowList && swapInfoAllowList.length  && !swapInfoAllowList.includes(match['GET_ADDRESS']))     ||
           (swapInfoBlockList && swapInfoBlockList.length  &&  swapInfoBlockList.includes(match['GET_ADDRESS']))     ||
           (matchInfoAllowList && matchInfoAllowList.length && !matchInfoAllowList.includes(swapInfo['GET_ADDRESS'])) ||
           (matchInfoBlockList && matchInfoBlockList.length &&  matchInfoBlockList.includes(swapInfo['GET_ADDRESS'])) ||
           (checkCounterpartySource && swapInfoAllowList && swapInfoAllowList.length && !swapInfoAllowList.includes(match['SOURCE'])) ||
           (checkCounterpartySource && swapInfoBlockList && swapInfoBlockList.length &&  swapInfoBlockList.includes(match['SOURCE'])) ||
           (checkCounterpartySource && matchInfoAllowList && matchInfoAllowList.length && !matchInfoAllowList.includes(swapInfo['SOURCE'])) ||
           (checkCounterpartySource && matchInfoBlockList && matchInfoBlockList.length &&  matchInfoBlockList.includes(swapInfo['SOURCE'])));
    },

    // Resolve candidate-independent refusals once, before any candidate page is read.
    async prepareSwapMatchOrigin(data, swap, swapInfo, ctx = {}){
        ctx = ctx || {};
        let hasGetToken = Object.prototype.hasOwnProperty.call(ctx, 'getTokenInfo');
        let hasGiveToken = Object.prototype.hasOwnProperty.call(ctx, 'giveTokenInfo');
        if((!hasGetToken || !hasGiveToken) && typeof this.indexerDb.getTokenInfo !== 'function')
            return ctx;
        if(!Object.prototype.hasOwnProperty.call(ctx, 'getTokenInfo'))
            ctx.getTokenInfo = await this.indexerDb.getTokenInfo(swapInfo['GET_TICK'],
                swap['BLOCK_INDEX'], swap['ACTION_INDEX'], { supply: false });
        if(!Object.prototype.hasOwnProperty.call(ctx, 'giveTokenInfo'))
            ctx.giveTokenInfo = await this.indexerDb.getTokenInfo(swapInfo['GIVE_TICK'],
                swap['BLOCK_INDEX'], swap['ACTION_INDEX'], { supply: false });
        let requirePositiveAmounts = gateRegistry.activeAt(POSITIVE_BALANCE_AMOUNTS_KEY,
            this.config['NETWORK'], this.config['COIN'], data['BLOCK_INDEX'], null);
        ctx.requirePositiveAmounts = requirePositiveAmounts;

        // An old origin can be re-matched by an edit or list change after activation.
        if(requirePositiveAmounts &&
           !module.exports.swapBalanceAmountsArePositive.call(this, swapInfo))
            return false;
        if(!await ownershipEscrow.canSettleOffer(this.indexerDb, this.config, data,
            swapInfo, ctx.giveTokenInfo))
            return false;

        // Skip a pre-activation offer whose canonical GIVE and GET token ids are equal.
        if(ctx.giveTokenInfo && ctx.getTokenInfo &&
           !this.util.isNull(ctx.giveTokenInfo['TICK_ID']) &&
           !this.util.isNull(ctx.getTokenInfo['TICK_ID']) &&
           String(ctx.giveTokenInfo['TICK_ID']) === String(ctx.getTokenInfo['TICK_ID']) &&
           gateRegistry.activeAt(SAME_TOKEN_REFUSAL_KEY, this.config['NETWORK'],
               this.config['COIN'], data['BLOCK_INDEX'], null))
            return false;

        return ctx;
    },

    // The first candidate that passes reciprocity and the allow/block lists, or false
    async findSwapMatch(data, swap, swapInfo, matches, ctx = null){
        if(!ctx)
            ctx = await module.exports.prepareSwapMatchOrigin.call(this, data, swap, swapInfo);
        if(!ctx)
            return false;
        ctx = await this.loadSwapLists(data, swap, swapInfo, ctx);
        ctx.perTokenPolicy = gateRegistry.activeAt(PAYOUT_POLICY_KEY, this.config['NETWORK'], this.config['COIN'], data['BLOCK_INDEX'], null);
        ctx.checkCounterpartySource = gateRegistry.activeAt(MARKET_LIST_SOURCE_KEY, this.config['NETWORK'], this.config['COIN'], data['BLOCK_INDEX'], null);

        // Loop through matches and take the first valid one
        for(let match of matches){
            if(!await ownershipEscrow.canSettleOffer(this.indexerDb, this.config, data,
                match, ctx.getTokenInfo))
                continue;
            if(ctx.requirePositiveAmounts &&
               !module.exports.swapBalanceAmountsArePositive.call(this, match))
                continue;
            let reciprocal = module.exports.swapCandidateIsReciprocal.call(this, swapInfo, match);
            let allowed = await module.exports.swapCandidateAllowed.call(this, data, swapInfo, match, ctx);
            if(reciprocal && allowed){
                return match;
            }
        }
        return false;
    }
};
