const { getLogger } = require('../../observability/index.js');
const gateRegistry = require('../../consensus/gate_registry');
const ownershipEscrow = require('../../consensus/ownership_escrow_gate.js');
const { tokenPolicyRejects } = require('../../consensus/order_swap_payout_policy/token_policy');
const { logField } = require('../../util/log_field.js');
const contractWork = require('../../consensus/contract_work_limit.js');

const EMPTY_ALLOW_LIST_KEY = 'empty_allow_list_denies_activation.EMPTY_ALLOW_LIST_DENIES';
const PAYOUT_POLICY_KEY = 'order_swap_payout_policy_activation.ORDER_SWAP_PAYOUT_POLICY_PER_TOKEN';
const MARKET_LIST_SOURCE_KEY = 'market_list_source_activation.MARKET_LIST_SOURCE_ACTIVATION';
const PRICE_CROSS_KEY = 'order_match_price_cross_activation.ORDER_MATCH_PRICE_CROSS_ACTIVATION';
const WAITING_PRICE_KEY = 'order_match_waiting_price_activation.ORDER_MATCH_WAITING_PRICE_ACTIVATION';
const SAME_TOKEN_REFUSAL_KEY = 'same_token_offer_refusal_activation.SAME_TOKEN_OFFER_REFUSAL_ACTIVATION';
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
 * ORDER_MATCH candidate gates: the token info and allow/block lists a pass reads
 * once, then per candidate the reciprocity gates, the remaining-amount and price
 * gates, the zero-fill and ownership-exactness gates and the allow/block lists.
 * fillMatch runs them in the order the matching loop always has and settles a
 * candidate that passes. The fill-amount arithmetic itself stays in order_match.js.
 *
 ********************************************************************/

// Reciprocity gate (defense-in-depth for the findOrderMatches reverse-leg
// constraint). Scoped to the INSTANT token-for-token path (all four ticks
// non-null); the native-coin / COINPay path (any null tick) settles two-phase
// with its own routing and is intentionally asymmetric, so it is left untouched.
// On the instant path settlement hardcodes reciprocity (releases/credits
// orderInfo.GET_TICK, matchInfo.GET_TICK), so BOTH legs must be an exact
// tick+coin mirror: what this order GIVES must equal what the match GETS, and
// what it GETS must equal what the match GIVES. A non-mirrored pair would credit
// the taker a token the maker never escrowed (a mint out of the global escrow pool).
function isTokenReciprocal(orderInfo, matchInfo){
    let bothTokenLegs = !this.util.isNull(orderInfo['GIVE_TICK']) && !this.util.isNull(orderInfo['GET_TICK']) &&
                        !this.util.isNull(matchInfo['GIVE_TICK']) && !this.util.isNull(matchInfo['GET_TICK']);
    if(bothTokenLegs &&
       (String(orderInfo['GIVE_TICK']) !== String(matchInfo['GET_TICK'])  || String(orderInfo['GIVE_COIN']) !== String(matchInfo['GET_COIN']) ||
        String(orderInfo['GET_TICK'])  !== String(matchInfo['GIVE_TICK']) || String(orderInfo['GET_COIN'])  !== String(matchInfo['GIVE_COIN']))){
        if(this.debug)
            getLogger().info('Skipping non-reciprocal match (tick/coin mismatch)',
                logField(orderInfo['GIVE_TICK']), logField(orderInfo['GET_TICK']),
                logField(matchInfo['GIVE_TICK']), logField(matchInfo['GET_TICK']));
        return false;
    }
    return true;
}

// A fill that quantized to zero on either side is dropped, never settled as dust
function isNonZeroFill(fill){
    let { give_amount, get_amount } = fill;

    // Ignore zero quantity GIVE
    if(this.util.bclte(give_amount, 0)){
        if(this.debug)
            getLogger().info('Skipping zero quantity GIVE amount ', give_amount);
        return false;
    }

    // Ignore zero quantity GET
    if(this.util.bclte(get_amount, 0)){
        if(this.debug)
            getLogger().info('Skipping zero quantity GET amount ', get_amount);
        return false;
    }
    return true;
}

// Ownership orders are single-fill: amounts must exactly equal the order's
// canonical sides (no partials). The counter-order must offer the full price.
function isOwnershipFillExact(orderInfo, matchInfo, fill, data){
    let { give_amount, get_amount } = fill;
    let orderIsOwnership = (Number(orderInfo['GIVE_OWNERSHIP']||0)==1 || Number(orderInfo['GET_OWNERSHIP']||0)==1);
    let matchIsOwnership = (Number(matchInfo['GIVE_OWNERSHIP']||0)==1 || Number(matchInfo['GET_OWNERSHIP']||0)==1);
    if(orderIsOwnership || matchIsOwnership){
        let waitingPrice = gateRegistry.activeAt(WAITING_PRICE_KEY, this.config['NETWORK'],
            this.config['COIN'], Number(data['BLOCK_INDEX']), null);
        if(waitingPrice){
            let giveMustBeOne = Number(orderInfo['GIVE_OWNERSHIP']||0) === 1 ||
                Number(matchInfo['GET_OWNERSHIP']||0) === 1;
            let getMustBeOne = Number(orderInfo['GET_OWNERSHIP']||0) === 1 ||
                Number(matchInfo['GIVE_OWNERSHIP']||0) === 1;
            let exactOwnershipUnits = (!giveMustBeOne || (!this.util.bcgt(give_amount, 1) && !this.util.bclt(give_amount, 1))) &&
                (!getMustBeOne || (!this.util.bcgt(get_amount, 1) && !this.util.bclt(get_amount, 1)));
            if(!exactOwnershipUnits && this.debug)
                getLogger().info('Skipping ownership match: ownership amount must be one', give_amount, get_amount);
            return exactOwnershipUnits;
        }
        let expectedGive = (Number(orderInfo['GIVE_OWNERSHIP']||0)==1) ? '1' : orderInfo['GIVE_AMOUNT'];
        let expectedGet  = (Number(orderInfo['GET_OWNERSHIP']||0)==1)  ? '1' : orderInfo['GET_AMOUNT'];
        // Equality is written as "not greater and not less" because these amounts are
        // BigNumber strings: a direct == compares text, so '1.0' and '1' would read as
        // different fills and an ownership order would be refused a counter-party that
        // offered exactly the asked price.
        let giveEqual = (!this.util.bcgt(give_amount, expectedGive) && !this.util.bclt(give_amount, expectedGive));
        let getEqual  = (!this.util.bcgt(get_amount,  expectedGet)  && !this.util.bclt(get_amount,  expectedGet));
        if(!giveEqual || !getEqual){
            if(this.debug)
                getLogger().info('Skipping ownership match: amounts must be exact (single-fill)', give_amount, expectedGive, get_amount, expectedGet);
            return false;
        }
    }
    return true;
}

// Installed onto Order_Match.prototype by index.js; each method runs with `this`
// bound to the handler, exactly as the class method it was.
module.exports = {

    // Token info for both ticks and the allow/block lists every candidate is checked against
    async loadOrderLists(data, orderInfo){

        // Get information on the tokens involved in the order
        let getTokenInfo  = await this.indexerDb.getTokenInfo(orderInfo['GET_TICK'],  data['BLOCK_INDEX'], data['ACTION_INDEX'], { supply: false });
        let giveTokenInfo = await this.indexerDb.getTokenInfo(orderInfo['GIVE_TICK'], data['BLOCK_INDEX'], data['ACTION_INDEX'], { supply: false });

        // List of addresses allowed or blocked from holding GET_TICK
        let getTokenAllowList = (getTokenInfo && !this.util.isNull(getTokenInfo['ALLOW_LIST'])) ? await this.indexerDb.getList(getTokenInfo['ALLOW_LIST'], data['BLOCK_INDEX']) : null;
        let getTokenBlockList = (getTokenInfo && !this.util.isNull(getTokenInfo['BLOCK_LIST'])) ? await this.indexerDb.getList(getTokenInfo['BLOCK_LIST'], data['BLOCK_INDEX']) : null;

        // List of addresses allowed or blocked from holding GIVE_TICK
        let giveTokenAllowList = (giveTokenInfo && !this.util.isNull(giveTokenInfo['ALLOW_LIST'])) ? await this.indexerDb.getList(giveTokenInfo['ALLOW_LIST'], data['BLOCK_INDEX']) : null;
        let giveTokenBlockList = (giveTokenInfo && !this.util.isNull(giveTokenInfo['BLOCK_LIST'])) ? await this.indexerDb.getList(giveTokenInfo['BLOCK_LIST'], data['BLOCK_INDEX']) : null;

        // List of addresses allowed or blocked from matching with this ORDER
        let orderInfoAllowList = (!this.util.isNull(orderInfo['ALLOW_LIST'])) ? await this.indexerDb.getList(orderInfo['ALLOW_LIST'], data['BLOCK_INDEX']) : null;
        let orderInfoBlockList = (!this.util.isNull(orderInfo['BLOCK_LIST'])) ? await this.indexerDb.getList(orderInfo['BLOCK_LIST'], data['BLOCK_INDEX']) : null;

        return { getTokenInfo, giveTokenInfo, getTokenAllowList, getTokenBlockList, giveTokenAllowList,
                 giveTokenBlockList, orderInfoAllowList, orderInfoBlockList };
    },

    // One candidate: every gate in the order the matching loop runs them, then the fill
    // amounts and settlement. A failed gate returns with no effect, where the loop body
    // this came from would `continue` to the next candidate.
    async fillMatch(data, orderInfo, matchInfo, order, match, lists, settledMatches=0){

        if(!await ownershipEscrow.canSettleOffer(this.indexerDb, this.config, data,
            orderInfo, lists.giveTokenInfo) ||
           !await ownershipEscrow.canSettleOffer(this.indexerDb, this.config, data,
            matchInfo, lists.getTokenInfo))
            return;

        // Skip a pre-activation offer whose canonical GIVE and GET token ids are equal.
        if(lists.giveTokenInfo && lists.getTokenInfo &&
           !this.util.isNull(lists.giveTokenInfo['TICK_ID']) &&
           !this.util.isNull(lists.getTokenInfo['TICK_ID']) &&
           String(lists.giveTokenInfo['TICK_ID']) === String(lists.getTokenInfo['TICK_ID']) &&
           gateRegistry.activeAt(SAME_TOKEN_REFUSAL_KEY, this.config['NETWORK'],
               this.config['COIN'], data['BLOCK_INDEX'], null))
            return;

        if(!isTokenReciprocal.call(this, orderInfo, matchInfo))
            return;
        if(!(await this.isNativeReciprocal(data, orderInfo, matchInfo)))
            return;

        // Set get/give remaining amounts for this order match
        match['GIVE_REMAINING'] = matchInfo['GIVE_REMAINING'];
        match['GET_REMAINING']  = matchInfo['GET_REMAINING'];

        // Display get/give remaining amounts
        if(this.debug){
            getLogger().info('ORDER - GET / GIVE remaining=', order['GIVE_REMAINING'], order['GET_REMAINING'])
            getLogger().info('MATCH - GIVE / GET remaining=', match['GET_REMAINING'],  match['GIVE_REMAINING'])
        }

        let priceCross = gateRegistry.activeAt(PRICE_CROSS_KEY, this.config['NETWORK'], this.config['COIN'], Number(data['BLOCK_INDEX']), null);
        if(!this.hasFillRoom(orderInfo, matchInfo, order, match, priceCross))
            return;

        // Both fill amounts at precision 64, snapped onto each side's tick grid (order_match.js)
        let fill = this.computeFillAmounts(orderInfo, matchInfo, order, lists, data);
        if(!isNonZeroFill.call(this, fill))
            return;
        if(!isOwnershipFillExact.call(this, orderInfo, matchInfo, fill, data))
            return;
        if(!(await this.isListAllowed(data, orderInfo, matchInfo, lists)))
            return;

        // The first fill is covered by the emission base. Every later fill pays its
        // measured 15,000-unit increment before it can write settlement rows.
        contractWork.chargeOrderMatch(this, data, settledMatches);
        // Book and settle the fill (order_match/settle.js)
        await this.settleFill(data, orderInfo, matchInfo, order, match, fill);
        return true;
    },

    // Native-coin (COINPay) reciprocity: the mirror of the bothTokenLegs gate for the
    // two-phase path. findOrderMatches enforces the forward leg strictly but NULL-relaxes
    // the reverse leg (orderInfo.GET == matchInfo.GIVE), so a token-for-COIN order
    // (GET_TICK null) can pair with a token-for-token maker whose GIVE_TICK is a real
    // token. That pair is NOT a coin trade: no side gives native coin to the coin-wanting
    // side, yet native settlement below would mint a bogus COINPay obligation and
    // mis-assign the coin/seller roles, because this file's GET_TICK-aware detection
    // disagrees with coinpay.js / coinpay_expire.js's single-GIVE_TICK detection and so
    // releases the wrong order's escrowed token. A legitimate native match mirrors both
    // legs exactly (null-to-null, or the same real token+coin), so exactly one side GIVES
    // native coin; anything else is rejected. Gated by COINPAY_NATIVE_RECIPROCITY because
    // it is consensus-visible (changes which matches settle) and must flip at a
    // coordinated block, staying byte-identical below it.
    async isNativeReciprocal(data, orderInfo, matchInfo){
        let anyNullTick = this.util.isNull(orderInfo['GIVE_TICK']) || this.util.isNull(orderInfo['GET_TICK']) ||
                          this.util.isNull(matchInfo['GIVE_TICK']) || this.util.isNull(matchInfo['GET_TICK']);
        if(anyNullTick && await this.actions.protocolChanges.isEnabled('COINPAY_NATIVE_RECIPROCITY', data['BLOCK_INDEX'])){
            let forwardMirror = (this.util.isNull(orderInfo['GIVE_TICK']) && this.util.isNull(matchInfo['GET_TICK'])) ||
                                (!this.util.isNull(orderInfo['GIVE_TICK']) && !this.util.isNull(matchInfo['GET_TICK']) &&
                                 String(orderInfo['GIVE_TICK']) === String(matchInfo['GET_TICK']) &&
                                 String(orderInfo['GIVE_COIN']) === String(matchInfo['GET_COIN']));
            let reverseMirror = (this.util.isNull(orderInfo['GET_TICK']) && this.util.isNull(matchInfo['GIVE_TICK'])) ||
                                (!this.util.isNull(orderInfo['GET_TICK']) && !this.util.isNull(matchInfo['GIVE_TICK']) &&
                                 String(orderInfo['GET_TICK']) === String(matchInfo['GIVE_TICK']) &&
                                 String(orderInfo['GET_COIN']) === String(matchInfo['GIVE_COIN']));
            if(!forwardMirror || !reverseMirror){
                if(this.debug)
                    getLogger().info('Skipping non-reciprocal native match (leg mismatch)',
                        logField(orderInfo['GIVE_TICK']), logField(orderInfo['GET_TICK']),
                        logField(matchInfo['GIVE_TICK']), logField(matchInfo['GET_TICK']));
                return false;
            }
        }
        return true;
    },

    // Both sides still have something to GIVE and GET, and the prices cross.
    // priceCross is the order_match_price_cross_activation era at the ORDER_MATCH block.
    hasFillRoom(orderInfo, matchInfo, order, match, priceCross){

        // Ignore if we have nothing left to GIVE
        if(this.util.bclte(match['GIVE_REMAINING'], 0) || this.util.bclte(order['GIVE_REMAINING'], 0)){
            if(this.debug)
                getLogger().info('Skipping: negative GIVE quantity remaining ', match['GIVE_REMAINING'], order['GIVE_REMAINING']);
            return false;
        }

        // Ignore if we have nothing left to GET
        if(this.util.bclte(match['GET_REMAINING'], 0) || this.util.bclte(order['GET_REMAINING'], 0)){
            if(this.debug)
                getLogger().info('Skipping: negative GET quantity remaining ', match['GET_REMAINING'], order['GET_REMAINING']);
            return false;
        }

        // Ignore price mismatches. GIVE_PRICE is GET_AMOUNT / GIVE_AMOUNT and GET_PRICE is
        // GIVE_AMOUNT / GET_AMOUNT (db/orders/order_info.js), so this order's GIVE_PRICE is
        // its ask and the resting order's GET_PRICE is its bid, both in this order's GET
        // units per GIVE unit. From the activation the pair is skipped when the ask exceeds
        // the bid; the fill then settles at this order's ratio, which never exceeds the
        // resting order's limit. Below it the legacy comparison runs the other way, kept
        // byte-for-byte so historical replay is unchanged.
        let mismatch = priceCross
            ? this.util.bcgt(orderInfo['GIVE_PRICE'], matchInfo['GET_PRICE'])
            : this.util.bcgt(matchInfo['GET_PRICE'], orderInfo['GIVE_PRICE']);
        if(mismatch){
            if(this.debug)
                getLogger().info('Skipping due to price mismatch ', matchInfo['GET_PRICE'], orderInfo['GIVE_PRICE']);
            return false;
        }
        return true;
    },

    // Each payout passes its received token's policy, this order's lists and the candidate's own
    async isListAllowed(data, orderInfo, matchInfo, lists){
        let { getTokenInfo, giveTokenInfo, getTokenAllowList, getTokenBlockList, giveTokenAllowList, giveTokenBlockList,
              orderInfoAllowList, orderInfoBlockList } = lists;

        // List of addresses allowed or blocked from matching with this matching ORDER
        let matchInfoAllowList = (!this.util.isNull(matchInfo['ALLOW_LIST'])) ? await this.indexerDb.getList(matchInfo['ALLOW_LIST'], data['BLOCK_INDEX']) : null;
        let matchInfoBlockList = (!this.util.isNull(matchInfo['BLOCK_LIST'])) ? await this.indexerDb.getList(matchInfo['BLOCK_LIST'], data['BLOCK_INDEX']) : null;

        // Deny an address when any attached allow list resolves empty after activation.
        let emptyAllowListDenies = gateRegistry.activeAt(EMPTY_ALLOW_LIST_KEY, this.config['NETWORK'], this.config['COIN'], data['BLOCK_INDEX'], null);
        // Readers turn a NULL list column into 0, and an edit can store 0 to remove
        // a list. Count only a nonzero id whose reader confirms a valid reference;
        // null membership means the validity gate rejected the stored reference.
        const attachedList = (id, list) => !this.util.isNull(id) && Number(id) !== 0 && Array.isArray(list);
        let deniedByEmptyAllowList = emptyAllowListDenies &&
            ((getTokenInfo && attachedList(getTokenInfo['ALLOW_LIST'], getTokenAllowList) && getTokenAllowList.length === 0) ||
             (giveTokenInfo && attachedList(giveTokenInfo['ALLOW_LIST'], giveTokenAllowList) && giveTokenAllowList.length === 0) ||
             (attachedList(orderInfo['ALLOW_LIST'], orderInfoAllowList) && orderInfoAllowList.length === 0) ||
             (attachedList(matchInfo['ALLOW_LIST'], matchInfoAllowList) && matchInfoAllowList.length === 0));

        // Check each payout against the policy for the token delivered there.
        let perTokenPolicy = gateRegistry.activeAt(PAYOUT_POLICY_KEY, this.config['NETWORK'], this.config['COIN'], data['BLOCK_INDEX'], null);
        let checkCounterpartySource = gateRegistry.activeAt(MARKET_LIST_SOURCE_KEY, this.config['NETWORK'], this.config['COIN'], data['BLOCK_INDEX'], null);
        if(deniedByEmptyAllowList ||
           tokenPolicyRejects(lists, orderInfo['GET_ADDRESS'], matchInfo['GET_ADDRESS'], perTokenPolicy) ||
           (orderInfoAllowList && orderInfoAllowList.length && !orderInfoAllowList.includes(matchInfo['GET_ADDRESS'])) ||
           (orderInfoBlockList && orderInfoBlockList.length &&  orderInfoBlockList.includes(matchInfo['GET_ADDRESS'])) ||
           (matchInfoAllowList && matchInfoAllowList.length && !matchInfoAllowList.includes(orderInfo['GET_ADDRESS'])) ||
           (matchInfoBlockList && matchInfoBlockList.length &&  matchInfoBlockList.includes(orderInfo['GET_ADDRESS'])) ||
           (checkCounterpartySource && orderInfoAllowList && orderInfoAllowList.length && !orderInfoAllowList.includes(matchInfo['SOURCE'])) ||
           (checkCounterpartySource && orderInfoBlockList && orderInfoBlockList.length &&  orderInfoBlockList.includes(matchInfo['SOURCE'])) ||
           (checkCounterpartySource && matchInfoAllowList && matchInfoAllowList.length && !matchInfoAllowList.includes(orderInfo['SOURCE'])) ||
           (checkCounterpartySource && matchInfoBlockList && matchInfoBlockList.length &&  matchInfoBlockList.includes(orderInfo['SOURCE']))){
            if(this.debug)
                getLogger().info('Skipping match due to allow/block list');
            return false;
        }
        return true;
    }
};
