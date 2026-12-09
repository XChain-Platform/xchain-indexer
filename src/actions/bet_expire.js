const { getLogger } = require('../observability/index.js');
const { logField } = require('../util/log_field.js');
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
 * XChain Platform Action - BET_EXPIRE
 *
 * System-injected when a feed reaches expire_at (deadline + refund_window)
 * without a resolve: every `open` bet is refunded in full, NO oracle fee,
 * the feed goes `expired`. Injected by the bounded end-of-block pass
 * (Utility.processBetPasses), never wallet-broadcast. The refund credits
 * are pre-funded by the bettors' place-time BET_PER_CREDIT gas, which is
 * what makes this pass free to run.
 *
 ********************************************************************/

class Bet_Expire {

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

    // Handle expiring a bet feed. data['ACTION_INDEX'] arrives as the FEED's action_index
    // (the processExpirations injection shape); a fresh action row is minted below for the
    // expire record itself.
    async parse(params, data, error){
        // Get info on the feed by its action_index
        let feedInfo = await this.indexerDb.getBetFeedInfo(data['ACTION_INDEX']);

        // Bail out if the feed no longer exists or already left the live statuses
        // (already expired / resolved / cancelled, or rolled back). This is the
        // idempotence guard for a crash-restart replay of the pass: re-processing
        // a block must not refund twice (the bet_status='open' predicate below is
        // the second, per-bet layer of the same guarantee)
        if(!feedInfo || !['open','closed'].includes(feedInfo['FEED_STATUS']))
            return;

        // A reorg can hand the per-block expiry sweep the same feed a second time, which is why
        // the guard above tests the feed's live status instead of remembering action indexes.

        // Feed tick info (refund credits at its decimals)
        this.util.addAddressTicker(feedInfo['SOURCE'], feedInfo['TICK']);

        // Mint a fresh action row for the expire record itself (ORDER_EXPIRE precedent):
        // the injected data carried the feed's index, not a new one of its own.
        let action = {};
        action['ACTION']      = 'BET_EXPIRE';
        action['BLOCK_INDEX'] = data['BLOCK_INDEX'];
        data['ACTION_INDEX']  = await this.indexerDb.createActionIndex(action);

        // Set the status to valid
        data['STATUS'] = 'valid';

        // Print status message
        getLogger().info("\t BET_EXPIRE : " + this.config['COIN'] + ':' + logField(feedInfo['ACTION_INDEX']) + ' : ' + logField(data['STATUS']));

        // Array of credits, debits, and escrows
        let credits = [],
            debits  = [],
            escrows = [];

        await this.refundOpenBets(data, feedInfo, credits, escrows);

        // Feed terminal flip: current-status column + terminal_block stamp + history
        // row (caused by this BET_EXPIRE's minted action row)
        await this.indexerDb.setBetFeedTerminal(feedInfo['ACTION_INDEX'], 'expired', data['BLOCK_INDEX']);
        await this.indexerDb.createBetFeedStatus(data['ACTION_INDEX'], feedInfo['ACTION_INDEX'], 'expired');

        // Process any transaction ledger changes (credits / debits / escrows)
        await this.util.processTransactionLedgerChanges(this.indexerDb, data, credits, debits, escrows);

        // Get a list of tickers & addresses
        let tickers   = this.util.getTickersList(),
            addresses = Object.keys(this.util.getAddressesList());

        // Update address balances and token supply
        await this.indexerDb.updateBalances(addresses);
        await this.indexerDb.updateTokens(tickers);

        // Create action mappings
        await this.mapper.createMappings(data);
    }

    // Refund every open bet in full (the normative bet_status='open' predicate;
    // rows another terminal path already moved are never selected). Terminal
    // credits are unconditional: they bypass sleeping and token-list checks,
    // nothing may wedge exit or escrow strands
    async refundOpenBets(data, feedInfo, credits, escrows){
        let openBets = await this.indexerDb.getOpenBetsByFeed(feedInfo['ACTION_INDEX']);
        for(let betRow of openBets){
            // Release escrow and credit the stake back to the ORIGINAL bettor
            // (BigNumber-space negation, not JS unary minus)
            escrows.push([feedInfo['TICK'], this.util.bcsub(0, betRow['AMOUNT'], 64), betRow['SOURCE']]);
            credits.push([feedInfo['TICK'], betRow['AMOUNT'], betRow['SOURCE']]);
            this.util.addAddressTicker(betRow['SOURCE'], feedInfo['TICK']);
        }
        // Flip every refunded bet and write its history row in set-based chunks
        // (a mass expiry would otherwise cost five serial round trips per bet)
        await this.indexerDb.settleBetsBatch(data['ACTION_INDEX'],
            openBets.map(betRow => betRow['ACTION_INDEX']), 'refunded', data['BLOCK_INDEX']);
    }
}

module.exports = Bet_Expire;
