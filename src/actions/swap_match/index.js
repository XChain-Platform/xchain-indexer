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
 * XChain Platform Action - SWAP_MATCH
 *
 * This action finds and processes matching swap actions
 *
 ********************************************************************/

// The handler's phases, grouped by concern and installed onto Swap_Match.prototype below
const matchPart  = require('./match.js');
const settlePart = require('./settle.js');
const marketExpiration = require('../../db/market_expiration');
const gateRegistry = require('../../consensus/gate_registry');
const contractWork = require('../../consensus/contract_work_limit.js');

const SWAP_EDIT_REMATCH_KEY = 'swap_edit_rematch_activation.SWAP_EDIT_REMATCH_ACTIVATION';
const MATCH_ORIGIN_OPEN_KEY = 'match_origin_open_activation.MATCH_ORIGIN_OPEN_ACTIVATION';
const MATCH_PAGE_SIZE = 128;

class Swap_Match {

    // Handle constructing a class instance
    constructor(action){
        // Setup short aliases
        this.actions   = action;
        this.config    = action.config;
        this.decoderDb = action.decoderDb;
        this.indexerDb = action.indexerDb;
        this.util      = action.util;
        this.mapper    = action.mapper;
    }

    // Handle looking for a matching swap
    async parse(params, data, error){

        // Clone the raw data into a swap object
        let swap = Object.assign({}, data);

        // Get information on a swap given the COIN network and SWAP_ACTION_INDEX
        let swapIndex = (!this.util.isNull(data['SWAP_ACTION_INDEX'])) ? data['SWAP_ACTION_INDEX'] : data['ACTION_INDEX'];
        let swapInfo  = await this.indexerDb.getSwapInfo(this.config['COIN'], swapIndex)

        // Bail out if swap no longer exists (already expired or rolled back)
        if(!swapInfo)
            return;

        // From the activation, a match must still originate from an open swap. LIST
        // rematching snapshots open offers before it runs the handlers, so an earlier step
        // can make a later origin terminal before this latest-row read, and a cancel
        // dispatches a match from the swap it has just cancelled.
        if(gateRegistry.activeAt(MATCH_ORIGIN_OPEN_KEY, this.config['NETWORK'],
            this.config['COIN'], data['BLOCK_INDEX'], null) && swapInfo['SWAP_STATUS'] !== 'open')
            return;

        // Get a list of any matching open swaps
        let matchSwap = gateRegistry.activeAt(SWAP_EDIT_REMATCH_KEY, this.config['NETWORK'],
            this.config['COIN'], data['BLOCK_INDEX'], null) ? swapInfo : data;
        if(marketExpiration.active(this.config, data))
            matchSwap = { ...matchSwap, BLOCK_INDEX: data['BLOCK_INDEX'], BLOCK_TIME: data['BLOCK_TIME'] };
        let sqlPolicy = typeof this.indexerDb.prepareSwapMatchPolicy === 'function'
            ? await this.indexerDb.prepareSwapMatchPolicy(matchSwap, data) : null;
        if(sqlPolicy && sqlPolicy.impossible)
            return;
        let matchContext = await this.prepareSwapMatchOrigin(data, swap, swapInfo,
            sqlPolicy && sqlPolicy.matchContext);
        if(!matchContext)
            return;
        let afterActionIndex = 0;
        while(true){
            let pageLimit = contractWork.orderReadCapacity(this, data, MATCH_PAGE_SIZE);
            if(pageLimit < 1)
                contractWork.chargeOrderReads(this, data, 1, 0);
            contractWork.chargeOrderReads(this, data, pageLimit, 0);
            let matches = sqlPolicy
                ? await this.indexerDb.findSwapMatches(matchSwap,
                    afterActionIndex, pageLimit, sqlPolicy)
                : await this.indexerDb.findSwapMatches(matchSwap,
                    afterActionIndex, pageLimit);
            let rowsRead = Number(matches && matches.readCount);
            if(!Number.isSafeInteger(rowsRead) || rowsRead < 0 || rowsRead > pageLimit)
                rowsRead = matches && Array.isArray(matches) ? matches.length : 0;
            contractWork.refundOrderReads(this, data, pageLimit - rowsRead);
            if(!matches || matches.length === 0)
                break;
            let pageCursor = Number(matches.pageCursor);
            if(!Number.isSafeInteger(pageCursor))
                pageCursor = Number(matches[matches.length - 1]['ACTION_INDEX']);

            // SQL applies the ownership mirror before paging. Keep this defense in depth so a
            // custom database adapter cannot admit a balance side against an ownership side.
            matches = matches.filter(m =>
                Number(m['GIVE_OWNERSHIP']||0) === Number(swapInfo['GET_OWNERSHIP']||0) &&
                Number(m['GET_OWNERSHIP']||0)  === Number(swapInfo['GIVE_OWNERSHIP']||0)
            );

            // The first candidate that passes reciprocity and the allow/block lists
            // (swap_match/match.js) wins in the same ascending action-index order as before.
            let matchInfo = matches.length
                ? await this.findSwapMatch(data, swap, swapInfo, matches, matchContext) : false;
            if(matchInfo){
                // A contract can emit SWAP. Charge its single settlement exactly as ORDER
                // charges one fill, before any settlement row is written.
                contractWork.chargeOrderMatch(this, data, 1);
                await this.settleSwapMatch(data, swapInfo, matchInfo);   // swap_match/settle.js
                break;
            }

            if(rowsRead < pageLimit)
                break;
            afterActionIndex = pageCursor;
        }

    }
}

// Install the phase methods from swap_match/ NON-ENUMERABLE, the shape the class body they
// came from produced: parse() reaches them as this.<method>, suites can stub them through
// Swap_Match.prototype, and for-in over a handler stays empty. Same install as db/index.js
// uses for its query mixins.
for(const part of [matchPart, settlePart]){
    const descriptors = Object.getOwnPropertyDescriptors(part);
    for(const key of Reflect.ownKeys(descriptors)) descriptors[key].enumerable = false;
    Object.defineProperties(Swap_Match.prototype, descriptors);
}

module.exports = Swap_Match;
