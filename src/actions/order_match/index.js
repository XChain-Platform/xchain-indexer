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
 * XChain Platform Action - ORDER_MATCH
 *
 * This action finds and processes matching order actions
 *
 ********************************************************************/

// The handler's phases, grouped by concern and installed onto Order_Match.prototype below:
// match.js (the per-candidate gates and fillMatch) and settle.js (booking and settlement).
// The fill-amount arithmetic stays in this file, below parse().
const matchPart  = require('./match.js');
const settlePart = require('./settle.js');
const marketExpiration = require('../../db/market_expiration');
const gateRegistry = require('../../consensus/gate_registry');
const contractWork = require('../../consensus/contract_work_limit.js');

const MATCH_ORIGIN_OPEN_KEY = 'match_origin_open_activation.MATCH_ORIGIN_OPEN_ACTIVATION';
const EQUAL_PRICE_OLDEST_FIRST_KEY = 'match_equal_price_oldest_first_activation.MATCH_EQUAL_PRICE_OLDEST_FIRST';
const PRICE_CROSS_KEY = 'order_match_price_cross_activation.ORDER_MATCH_PRICE_CROSS_ACTIVATION';
const WAITING_PRICE_KEY = 'order_match_waiting_price_activation.ORDER_MATCH_WAITING_PRICE_ACTIVATION';
const ORDER_MATCH_PAGE_LIMIT = 128;

function mulDivCeil(util, amount, numerator, denominator, decimals){
    let places = parseInt(decimals);
    let floored = util.bcmuldivfloor(amount, numerator, denominator, places);
    let required = util.bcnum(amount).times(util.bcnum(numerator));
    let covered = util.bcnum(floored).times(util.bcnum(denominator));
    if(covered.gte(required))
        return floored;
    let unit = places === 0 ? '1' : `0.${'0'.repeat(places - 1)}1`;
    return util.bcadd(floored, unit, places);
}

class Order_Match {

    // Handle constructing a class instance
    constructor(action){
        // Setup short aliases
        this.actions   = action;
        this.config    = action.config;
        this.decoderDb = action.decoderDb;
        this.indexerDb = action.indexerDb;
        this.util      = action.util;
        this.mapper    = action.mapper;

        // Flag to print debugging messages to the console
        this.debug = false;
    }

    // Handle looking for matching orders
    async parse(params, data, error){

        // Placeholder to store match and order info (get/give remaining amounts)
        let match = {};
        let order = {};

        // Get information on a order given the COIN network and ORDER_ACTION_INDEX
        let orderIndex = (data['ORDER_ACTION_INDEX']) ? data['ORDER_ACTION_INDEX'] : data['ACTION_INDEX'];
        let orderInfo  = await this.indexerDb.getOrderInfo(this.config['COIN'], orderIndex);

        // Bail out if order no longer exists (already expired or rolled back)
        if(!orderInfo)
            return;

        // From the activation, a match must still originate from an open order. LIST
        // rematching snapshots open offers before it runs the handlers, so an earlier step
        // can make a later origin terminal before this latest-row read, and a cancel
        // dispatches a match from the order it has just cancelled.
        if(gateRegistry.activeAt(MATCH_ORIGIN_OPEN_KEY, this.config['NETWORK'],
            this.config['COIN'], data['BLOCK_INDEX'], null) && orderInfo['ORDER_STATUS'] !== 'open')
            return;

        // Apply FIFO only after its height so equal-price historical matches retain their
        // newest-first candidate order below activation.
        let oldestEqualPriceFirst = gateRegistry.activeAt(EQUAL_PRICE_OLDEST_FIRST_KEY,
            this.config['NETWORK'], this.config['COIN'], data['BLOCK_INDEX'], null);
        let matchOrder = marketExpiration.active(this.config, data)
            ? { ...orderInfo, BLOCK_INDEX: data['BLOCK_INDEX'], BLOCK_TIME: data['BLOCK_TIME'] }
            : orderInfo;
        let pagedMethods = typeof this.indexerDb.getOrderMatchCandidatePage === 'function' &&
            typeof this.indexerDb.getOrderMatchBookKey === 'function';
        let exactNativePair = pagedMethods && oldestEqualPriceFirst &&
            await this.actions.protocolChanges.isEnabled('COINPAY_NATIVE_RECIPROCITY', data['BLOCK_INDEX']);
        if(exactNativePair){
            matchOrder['MATCH_BOOK_KEY'] = await this.indexerDb.getOrderMatchBookKey(orderIndex);
            if(!matchOrder['MATCH_BOOK_KEY'])
                throw new Error('ORDER match book key is missing');
            await this.parseMatchPages(data, orderInfo, matchOrder, oldestEqualPriceFirst);
            return;
        }
        let matches = oldestEqualPriceFirst
            ? await this.indexerDb.findOrderMatches(matchOrder, true)
            : await this.indexerDb.findOrderMatches(matchOrder);

        // Filter for ownership compatibility: an ownership-side and a balance-side
        // never match; both sides' GIVE_OWNERSHIP / GET_OWNERSHIP must mirror.
        if(matches){
            matches = matches.filter(m =>
                Number(m['GIVE_OWNERSHIP']||0) === Number(orderInfo['GET_OWNERSHIP']||0) &&
                Number(m['GET_OWNERSHIP']||0)  === Number(orderInfo['GIVE_OWNERSHIP']||0)
            );
            // Collapse an emptied list back to false: every test below asks whether `matches`
            // is truthy, and an empty array answers yes, so the fill loop would run over
            // nothing and record a match that never happened.
            if(matches.length === 0) matches = false;
        }

        if(matches){

            // Token info and the allow/block lists every candidate is checked against
            // (order_match/match.js)
            let lists = await this.loadOrderLists(data, orderInfo);

            // Set get/give remaining amounts for this order
            order['GIVE_REMAINING'] = orderInfo['GIVE_REMAINING'];
            order['GET_REMAINING']  = orderInfo['GET_REMAINING'];
            let settledMatches = 0;

            // Loop through matches and determine if we have a valid match
            for(let matchInfo of matches){

                // Reset the address/tickers/transactions list on each match
                this.util.resetLists();

                // Preserve the legacy final list reset, but stop scanning candidates once
                // either running side of the taker has been exhausted.
                if(this.util.bclte(order['GIVE_REMAINING'], 0) || this.util.bclte(order['GET_REMAINING'], 0))
                    break;

                // Gate, size and settle this candidate (order_match/match.js)
                if(await this.fillMatch(data, orderInfo, matchInfo, order, match, lists,
                    settledMatches))
                    settledMatches++;
            }
        }
    }

    async parseMatchPages(data, orderInfo, matchOrder, oldestEqualPriceFirst){
        let order = {
            GIVE_REMAINING: orderInfo['GIVE_REMAINING'],
            GET_REMAINING: orderInfo['GET_REMAINING'],
        };
        let match = {};
        let lists = null;
        let settledMatches = 0;
        let cursor = {};
        let priceCross = gateRegistry.activeAt(PRICE_CROSS_KEY, this.config['NETWORK'],
            this.config['COIN'], Number(data['BLOCK_INDEX']), null);

        while(true){
            let pageLimit = contractWork.orderReadCapacity(this, data, ORDER_MATCH_PAGE_LIMIT);
            if(pageLimit < 1)
                contractWork.chargeOrderReads(this, data, 1, 0);
            contractWork.chargeOrderReads(this, data, pageLimit, 0);
            let candidates = await this.indexerDb.getOrderMatchCandidatePage(matchOrder, {
                limit: pageLimit,
                priceCross,
                oldestEqualPriceFirst,
                ...cursor,
            });
            candidates = candidates || [];
            contractWork.refundOrderReads(this, data, pageLimit - candidates.length);
            let fills = candidates.reduce((total, row) =>
                total + (Number(row.fill_count) || 0), 0);
            contractWork.chargeOrderReads(this, data, 0, fills);
            if(!candidates || candidates.length === 0) break;

            let exhausted = this.util.bclte(order['GIVE_REMAINING'], 0) ||
                this.util.bclte(order['GET_REMAINING'], 0);
            if(!exhausted){
                let matches = await this.indexerDb.getOrderInfoBatch(candidates);
                matches = matches.filter(matchInfo => matchInfo &&
                    Number(matchInfo['GIVE_OWNERSHIP'] || 0) === Number(orderInfo['GET_OWNERSHIP'] || 0) &&
                    Number(matchInfo['GET_OWNERSHIP'] || 0) === Number(orderInfo['GIVE_OWNERSHIP'] || 0));
                if(matches.length > 0 && lists === null)
                    lists = await this.loadOrderLists(data, orderInfo);

                for(let matchInfo of matches){
                    this.util.resetLists();
                    if(this.util.bclte(order['GIVE_REMAINING'], 0) ||
                       this.util.bclte(order['GET_REMAINING'], 0))
                        break;
                    if(await this.fillMatch(data, orderInfo, matchInfo, order, match, lists, settledMatches))
                        settledMatches++;
                }
            }
            if(this.util.bclte(order['GIVE_REMAINING'], 0) ||
               this.util.bclte(order['GET_REMAINING'], 0))
                break;
            if(candidates.length < pageLimit)
                break;
            let last = candidates[candidates.length - 1];
            cursor = {
                afterPriceKey: last.match_price_key,
                afterActionIndex: last.action_index,
            };
        }
    }

    // Calculate the give and get amounts for this order match.
    //
    // Both orders constrain the trade: give_amount (orderInfo.GIVE_TICK =
    // matchInfo.GET_TICK) is bounded by matchInfo.GET_REMAINING and the taker's RUNNING
    // give-remaining; get_amount (orderInfo.GET_TICK = matchInfo.GIVE_TICK) by
    // matchInfo.GIVE_REMAINING and the taker's RUNNING get-remaining. The taker bound
    // must read order[...] (decremented after each fill), NOT orderInfo[...] (fetched
    // once above, never refreshed): across two makers in one pass the stale bound would
    // let a later fill release more escrow than the taker still has, over-releasing and
    // tripping the per-block supply sanity check.
    // Take whichever pair tightens first as the bottleneck, then derive the other amount
    // from the price at precision 64 (matching GET_PRICE/GIVE_PRICE), so the intermediate
    // carries no rounding noise; final quantization happens below.
    //
    // Kept in this file rather than order_match/: the DEX fill-quantization parity suite
    // reads this file's source and pins both clamp multiplications and both tick snaps.
    computeFillAmounts(orderInfo, matchInfo, order, lists, data){
        let { giveTokenInfo, getTokenInfo } = lists;
        let max_give = this.util.bclt(matchInfo['GET_REMAINING'], order['GIVE_REMAINING'])
            ? matchInfo['GET_REMAINING']
            : order['GIVE_REMAINING'];
        let max_get = this.util.bclt(matchInfo['GIVE_REMAINING'], order['GET_REMAINING'])
            ? matchInfo['GIVE_REMAINING']
            : order['GET_REMAINING'];
        let give_from_get = this.util.bcmul(max_get, orderInfo['GET_PRICE'], 64);
        let give_amount, get_amount;
        if (this.util.bcgt(give_from_get, max_give)) {
            // give-side is the bottleneck: clamp give and derive get
            give_amount = max_give;
            get_amount  = this.util.bcmul(max_give, orderInfo['GIVE_PRICE'], 64);
        } else {
            // get-side is the bottleneck (or both equal): use full max_get
            give_amount = give_from_get;
            get_amount  = max_get;
        }

        // Snap each settled amount onto its own tick's decimal grid (give_amount in
        // orderInfo.GIVE_TICK = matchInfo.GET_TICK, get_amount in orderInfo.GET_TICK =
        // matchInfo.GIVE_TICK; native-coin sides, meaning a null tick and null tokenInfo,
        // use COIN_DECIMALS). This enforces indivisibility: a 0-decimal (NFT) tick is forced
        // to integer fills, and any token's fill is freed of sub-unit dust. Each derived
        // amount is <= its side's on-grid max, so rounding can never exceed the escrowed
        // remaining; a fill that rounds to zero is dropped by the guards just below.
        let giveDecimals = giveTokenInfo ? giveTokenInfo['DECIMALS'] : this.config['COIN_DECIMALS'];
        let getDecimals  = getTokenInfo  ? getTokenInfo['DECIMALS']  : this.config['COIN_DECIMALS'];
        give_amount = this.util.bcround(give_amount, giveDecimals);
        get_amount  = this.util.bcround(get_amount,  getDecimals);

        let waitingPrice = data && gateRegistry.activeAt(WAITING_PRICE_KEY,
            this.config['NETWORK'], this.config['COIN'], Number(data['BLOCK_INDEX']), null);
        let completePrice = !this.util.isNull(matchInfo['GIVE_AMOUNT']) &&
            !this.util.isNull(matchInfo['GET_AMOUNT']);
        if(!waitingPrice || !completePrice)
            return { give_amount, get_amount, giveDecimals, getDecimals };

        let affordableGet = this.util.bcmuldivfloor(max_give, matchInfo['GIVE_AMOUNT'],
            matchInfo['GET_AMOUNT'], getDecimals);
        let waitingGive = this.util.bcmulfloor(matchInfo['GIVE_REMAINING'], 1, getDecimals);
        get_amount = this.util.bclt(affordableGet, waitingGive) ? affordableGet : waitingGive;
        if(this.util.bclte(max_get, get_amount))
            get_amount = max_get;
        give_amount = mulDivCeil(this.util, get_amount, matchInfo['GET_AMOUNT'],
            matchInfo['GIVE_AMOUNT'], giveDecimals);

        return { give_amount, get_amount, giveDecimals, getDecimals };
    }
}

// Install the phase methods from order_match/ NON-ENUMERABLE, the shape the class body they
// came from produced: parse() reaches them as this.<method>, suites can stub them through
// Order_Match.prototype, and for-in over a handler stays empty. Same install as db/index.js
// uses for its query mixins.
for(const part of [matchPart, settlePart]){
    const descriptors = Object.getOwnPropertyDescriptors(part);
    for(const key of Reflect.ownKeys(descriptors)) descriptors[key].enumerable = false;
    Object.defineProperties(Order_Match.prototype, descriptors);
}

module.exports = Order_Match;
