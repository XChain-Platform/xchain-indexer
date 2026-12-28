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
 * XChain Indexer - Database mixin part: orders (order info)
 *
 * The reads the matcher and settlement build an order from: candidate matches, the order row with its edits, and the amounts still open.
 * A part of the orders mixin: src/db/orders/index.js merges it into the one method set that
 * db/index.js installs onto Database.prototype, so call sites stay this.db.<method>().
 *
 ********************************************************************/

const marketExpiration = require('../market_expiration');

const { exactU64 } = require('../database/exact_u64.js');
const { orderGivePriceKey } = require('./order_rows.js');

const ORDER_MATCH_PAGE_LIMIT = 128;

// findOrderMatches' candidate query: every open order from another address that takes the
// other side of the order being matched. The text is unchanged; the reverse-leg notes ride
// inside it as SQL comments.
const ORDER_MATCH_CANDIDATES_SQL = `SELECT
                        c1.coin,
                        o2.action_index
                    FROM
                        orders o1,
                        orders o2
                        INNER JOIN index_coins    c1 ON (c1.id=o2.get_coin_id)
                        INNER JOIN actions        a1 ON (a1.action_index=o2.action_index)
                        INNER JOIN transactions   t1 ON (t1.tx_index=a1.tx_index)
                        INNER JOIN order_statuses s1 ON (s1.order_action_index=o2.action_index)
                        INNER JOIN index_statuses s2 ON (s2.id=s1.status_id)
                    WHERE
                        s1.action_index = (
                            SELECT
                                MAX(s3.action_index)
                            FROM
                                order_statuses s3
                            WHERE
                                s3.order_action_index=o2.action_index
                        ) AND
                        o1.give_coin_id=o2.get_coin_id AND
                        (o1.give_tick_id=o2.get_tick_id OR (o1.give_tick_id IS NULL AND o2.get_tick_id IS NULL)) AND
                        -- Reverse leg: what o1 GETS must be exactly what o2 GIVES. Without this the
                        -- predicate binds only the forward side (o1.give == o2.get), so a taker
                        -- offering o1.give could match a maker giving a DIFFERENT token than o1.get,
                        -- and order_match settlement (which hardcodes reciprocity via orderInfo.GET_TICK)
                        -- would credit the taker a token the maker never escrowed - minting it from the
                        -- global escrow pool while the maker's real token is stranded, and the
                        -- +credit / -phantom-escrow net to zero so the supply sanityCheck never trips.
                        -- NULL-safe like the give leg (native-coin sides carry a NULL tick).
                        o1.get_coin_id=o2.give_coin_id AND
                        -- Enforced only when both reverse ticks are real tokens (the instant
                        -- token-for-token path, where the mint bug lives). If either side is a
                        -- native-coin leg (NULL tick) the match routes through the two-phase
                        -- COINPay settlement, which is intentionally asymmetric, so leave it alone.
                        (o1.get_tick_id=o2.give_tick_id OR o1.get_tick_id IS NULL OR o2.give_tick_id IS NULL) AND
                        o1.action_index=? AND
                        a1.source_id!=? AND
                        s2.status='open'
                    ORDER BY
                        o2.action_index ASC`;

const ORDER_MATCH_FILL_COUNT_SQL = `((SELECT COUNT(*)
                            FROM order_matches mg
                            INNER JOIN index_statuses msg ON (msg.id=mg.status_id)
                            WHERE mg.give_action_index=o2.action_index AND
                                  msg.status IN ('valid','pending_coinpay')) +
                         (SELECT COUNT(*)
                            FROM order_matches mt
                            INNER JOIN index_statuses mst ON (mst.id=mt.status_id)
                            WHERE mt.get_action_index=o2.action_index AND
                                  mst.status IN ('valid','pending_coinpay'))) AS fill_count`;

// getOrderAmountsRemaining's opening read: the amounts an order was created with, before
// the matched amounts are deducted.
const ORDER_OPENING_AMOUNTS_SQL = `SELECT
                        o.give_coin_id,
                        o.give_tick_id,
                        o.give_amount,
                        o.give_ownership,
                        o.get_coin_id,
                        o.get_tick_id,
                        o.get_amount,
                        o.get_ownership
                    FROM
                        orders o
                        INNER JOIN index_statuses s ON (s.id=o.status_id)
                    WHERE
                        o.action_index=? AND
                        s.status=?`;

// getOrderInfo's query. The coin filter is optional, so the statement is built per call;
// with or without it the text is the one the method issued inline.
function orderInfoSql(coin){
    return `SELECT
                        o1.action_index,
                        t2.tick as give_tick,
                        o1.give_amount,
                        o1.give_ownership,
                        c1.coin as get_coin,
                        t3.tick as get_tick,
                        o1.get_amount,
                        o1.get_ownership,
                        a2.address as source,
                        a3.address as get_address,
                        o1.expiration,
                        o1.allow_list,
                        o1.block_list,
                        m1.memo,
                        s2.status,
                        s3.status as order_status,
                        o1.payout_legs,
                        b1.block_index,
                        b1.block_time
                    FROM
                        orders o1
                        INNER JOIN actions         a1 ON (a1.action_index=o1.action_index)
                        INNER JOIN transactions    t1 ON (t1.tx_index=a1.tx_index)
                        LEFT  JOIN blocks          b1 ON (b1.block_index=t1.block_index)
                        INNER JOIN index_addresses a2 ON (a2.id=a1.source_id)
                        INNER JOIN index_addresses a3 ON (a3.id=o1.get_address_id)
                        LEFT  JOIN index_tickers   t2 ON (t2.id=o1.give_tick_id)
                        LEFT  JOIN index_tickers   t3 ON (t3.id=o1.get_tick_id)
                        INNER JOIN index_coins     c1 ON (c1.id=o1.get_coin_id)
                        LEFT  JOIN index_memos     m1 ON (m1.id=o1.memo_id)
                        INNER JOIN order_statuses  s1 ON (s1.order_action_index=o1.action_index)
                        INNER JOIN index_statuses  s2 ON (s2.id=o1.status_id)
                        INNER JOIN index_statuses  s3 ON (s3.id=s1.status_id)
                    WHERE 
                        s1.action_index = (
                            SELECT
                                MAX(s4.action_index)
                            FROM
                                order_statuses s4
                            WHERE
                                s4.order_action_index=o1.action_index
                        ) AND
                        ${coin ? 'c1.coin=? AND' : ''}
                        o1.action_index=?
                    LIMIT 1`;
}

function inList(values){
    return values.map(() => '?').join(', ');
}

function orderInfoBatchSql(action_indexes){
    return orderInfoSql(false)
        .replace('o1.action_index=?', `o1.action_index IN (${inList(action_indexes)})`)
        .replace(/\s+LIMIT 1$/, '');
}

function effectiveEditFieldSql(field){
    return `(SELECT o.${field}
                    FROM order_edits o
                    INNER JOIN index_statuses s ON (s.id=o.status_id)
                    WHERE o.order_action_index=requested.order_action_index AND
                          s.status='valid' AND
                          o.${field} IS NOT NULL
                    ORDER BY o.action_index DESC
                    LIMIT 1) AS ${field}`;
}

function effectiveEditsBatchSql(action_indexes){
    let requested = action_indexes.map((unused, index) =>
        `${index === 0 ? 'SELECT' : 'UNION ALL SELECT'} ? AS order_action_index`).join('\n');
    return `SELECT
                requested.order_action_index,
                ${effectiveEditFieldSql('expiration')},
                ${effectiveEditFieldSql('allow_list')},
                ${effectiveEditFieldSql('block_list')}
            FROM
                (${requested}) requested`;
}

function orderFromRow(db, row){
    let order = { GIVE_COIN: db.config['COIN'] };
    for(let key in row){
        let name  = String(key).toUpperCase();
        let value = row[key];
        if(['EXPIRATION', 'ALLOW_LIST', 'BLOCK_LIST'].includes(name))
            value = exactU64(value) ?? Number(value);
        else if(['ACTION_INDEX', 'BLOCK_INDEX', 'BLOCK_TIME', 'GIVE_OWNERSHIP', 'GET_OWNERSHIP'].includes(name))
            value = Number(value);
        order[name] = value;
    }
    return order;
}

function applyOrderState(db, order, edit, amounts){
    if(edit.expiration)
        order['EXPIRATION'] = edit.expiration;
    if(edit.allow_list !== false)
        order['ALLOW_LIST'] = edit.allow_list;
    if(edit.block_list !== false)
        order['BLOCK_LIST'] = edit.block_list;
    if(order['GIVE_OWNERSHIP'] == 1 && db.util.isNull(order['GIVE_AMOUNT']))
        order['GIVE_AMOUNT'] = '1';
    if(order['GET_OWNERSHIP'] == 1 && db.util.isNull(order['GET_AMOUNT']))
        order['GET_AMOUNT'] = '1';
    order['GIVE_PRICE'] = db.util.getPrice(order['GET_AMOUNT'],  order['GIVE_AMOUNT']);
    order['GET_PRICE']  = db.util.getPrice(order['GIVE_AMOUNT'], order['GET_AMOUNT']);
    order['GIVE_REMAINING'] = amounts[0];
    order['GET_REMAINING']  = amounts[1];
    return order;
}

function emptyOrderEdit(){
    return {
        expiration: false,
        allow_list: false,
        block_list: false
    };
}

function applyEditRow(db, edit, row){
    if(!db.util.isNull(row.expiration) && db.util.isNumeric(row.expiration)) edit.expiration = exactU64(row.expiration);
    if(!db.util.isNull(row.allow_list) && db.util.isNumeric(row.allow_list)) edit.allow_list = exactU64(row.allow_list);
    if(!db.util.isNull(row.block_list) && db.util.isNumeric(row.block_list)) edit.block_list = exactU64(row.block_list);
}

function openingAmounts(row){
    if(!row)
        return [0, 0];
    return [
        (row.give_ownership == 1) ? '1' : row.give_amount,
        (row.get_ownership  == 1) ? '1' : row.get_amount
    ];
}

function subtractMatch(db, action_index, amounts, row){
    let give_amount = (row.get_action_index==action_index) ? row.give_amount : row.get_amount;
    let get_amount  = (row.get_action_index==action_index) ? row.get_amount  : row.give_amount;
    amounts[0] = db.util.bcsub(amounts[0], give_amount, 64);
    amounts[1] = db.util.bcsub(amounts[1], get_amount, 64);
}

module.exports = {

    async getOrderMatchBookKey(action_index){
        let rows = await this.doQuery(`SELECT
                        give_coin_id,
                        give_tick_id,
                        get_coin_id,
                        get_tick_id
                    FROM orders
                    WHERE action_index=?`, [action_index]);
        return rows[0] || false;
    },

    async getOrderMatchCandidatePage(data, options={}){
        let book = data['MATCH_BOOK_KEY'];
        if(!book || (marketExpiration.active(this.config, data) &&
           this.util.bclt(data['EXPIRATION'], data['BLOCK_TIME'])))
            return [];
        let source_id = await this.createAddress(data['SOURCE']);
        let priceKey = data['GIVE_PRICE_KEY'] || orderGivePriceKey(this.util, data);
        if(!priceKey) return [];
        let limit = Number(options.limit || ORDER_MATCH_PAGE_LIMIT);
        if(!Number.isSafeInteger(limit) || limit < 1 || limit > ORDER_MATCH_PAGE_LIMIT)
            throw new Error('invalid ORDER match page limit');
        let priceComparison = options.priceCross === true ? '>=' : '<=';
        let actionComparison = options.oldestEqualPriceFirst === true ? '>' : '<';
        let actionDirection = options.oldestEqualPriceFirst === true ? 'ASC' : 'DESC';
        let cursorSql = '';
        let cursorArgs = [];
        if(options.afterPriceKey !== undefined && options.afterActionIndex !== undefined){
            cursorSql = `AND (o2.match_price_key < ? OR
                                  (o2.match_price_key = ? AND o2.action_index ${actionComparison} ?))`;
            cursorArgs = [options.afterPriceKey, options.afterPriceKey, options.afterActionIndex];
        }
        let expirationSql = '';
        let expirationArgs = [];
        if(marketExpiration.active(this.config, data)){
            expirationSql = 'AND ' + marketExpiration.effectiveExpirationSql('order', 'o2') + ' >= ?';
            expirationArgs = [data['BLOCK_TIME']];
        }
        let selectSql = `c1.coin,
                        o2.action_index,
                        o2.match_price_key,
                        ${ORDER_MATCH_FILL_COUNT_SQL}`;
        let suffixSql = `ORDER BY
                        o2.match_price_key DESC,
                        o2.action_index ${actionDirection}
                    LIMIT ?`;
        let query = `SELECT
                        ${selectSql}
                    FROM
                        orders o2 FORCE INDEX (match_book)
                        INNER JOIN index_coins c1 ON (c1.id=o2.get_coin_id)
                        INNER JOIN actions a1 ON (a1.action_index=o2.action_index)
                    WHERE
                        o2.get_coin_id=? AND
                        o2.get_tick_id <=> ? AND
                        o2.give_coin_id=? AND
                        o2.give_tick_id <=> ? AND
                        a1.source_id!=? AND
                        (SELECT ls.status
                            FROM order_statuses los
                            INNER JOIN index_statuses ls ON (ls.id=los.status_id)
                            WHERE los.order_action_index=o2.action_index
                            ORDER BY los.action_index DESC
                            LIMIT 1)='open' AND
                        o2.match_price_key IS NOT NULL AND
                        o2.match_price_key ${priceComparison} ?
                        ${expirationSql}
                        ${cursorSql}
                    ${suffixSql}`;
        let args = [book.give_coin_id, book.give_tick_id,
            book.get_coin_id, book.get_tick_id, source_id, priceKey]
            .concat(expirationArgs, cursorArgs, [limit]);
        return this.doQuery(query, args);
    },

    // Handle looking up potential order matches
    async findOrderMatches(data, oldestEqualPriceFirst=false){
        let matches = false;
        // Normalize data
        let source_id    = await this.createAddress(data['SOURCE']);
        let action_index = data['ACTION_INDEX'];
        // Lookup any matching orders from different addresses (not SOURCE)
        let query = ORDER_MATCH_CANDIDATES_SQL;
        let args = [action_index, source_id];
        if(marketExpiration.active(this.config, data)){
            query = query.replace("s2.status='open'", "s2.status='open' AND " +
                marketExpiration.effectiveExpirationSql('order', 'o2') + ' >= ? AND ' +
                marketExpiration.effectiveExpirationSql('order', 'o1') + ' >= ?');
            args.push(data['BLOCK_TIME'], data['BLOCK_TIME']);
        }
        let results = await this.doQuery(query, args);
        if(results.length > 0){
            matches = await this.getOrderInfoBatch(results);
        }
        // Sort equal-price makers oldest-first only when the caller has activated FIFO.
        if(matches){
            matches = oldestEqualPriceFirst
                ? this.util.sortPriceActionIndex(matches, true)
                : this.util.sortPriceActionIndex(matches);
        }
        return matches;
    },

    async getOrderInfo(coin, action_index){
        let order = false;
        let query = orderInfoSql(coin);
        let args  = coin ? [coin, action_index] : [action_index];
        let results = await this.doQuery(query, args);
        if(results.length > 0)
            order = orderFromRow(this, results[0]);
        // Get additional information on this order
        if(order){
            // Get updated order properties from the order_edits table
            let edit = await this.getOrderEdits(action_index);
            // Determine order amounts remaining
            let amounts = await this.getOrderAmountsRemaining(action_index);
            applyOrderState(this, order, edit, amounts);
        }
        return order;
    },

    async getOrderInfoBatch(candidates){
        if(!Array.isArray(candidates) || candidates.length === 0)
            return [];

        let action_indexes = [...new Set(candidates.map(row => row.action_index))];
        let marks = inList(action_indexes);
        let order_rows = await this.doQuery(orderInfoBatchSql(action_indexes), action_indexes);

        let edit_query = effectiveEditsBatchSql(action_indexes);
        let edit_rows = await this.doQuery(edit_query, action_indexes);

        let opening_query = `SELECT
                                o.action_index,
                                o.give_coin_id,
                                o.give_tick_id,
                                o.give_amount,
                                o.give_ownership,
                                o.get_coin_id,
                                o.get_tick_id,
                                o.get_amount,
                                o.get_ownership
                            FROM
                                orders o
                                INNER JOIN index_statuses s ON (s.id=o.status_id)
                            WHERE
                                o.action_index IN (${marks}) AND
                                s.status=?`;
        let opening_rows = await this.doQuery(opening_query, action_indexes.concat(['valid']));

        let match_query = `SELECT
                                m.give_action_index,
                                m.get_action_index,
                                m.give_amount,
                                m.get_amount
                            FROM
                                order_matches m
                                INNER JOIN index_statuses s ON (s.id=m.status_id)
                            WHERE
                                (m.give_action_index IN (${marks}) OR m.get_action_index IN (${marks})) AND
                                s.status IN (?, ?)
                            ORDER BY action_index ASC`;
        let match_rows = await this.doQuery(match_query,
            action_indexes.concat(action_indexes, ['valid', 'pending_coinpay']));

        let orders_by_index = new Map(order_rows.map(row => [String(row.action_index), row]));
        let edits_by_index = new Map(action_indexes.map(index => [String(index), emptyOrderEdit()]));
        let openings_by_index = new Map(opening_rows.map(row => [String(row.action_index), row]));
        let matches_by_index = new Map(action_indexes.map(index => [String(index), []]));
        for(let row of edit_rows)
            applyEditRow(this, edits_by_index.get(String(row.order_action_index)), row);
        for(let row of match_rows){
            let give_key = String(row.give_action_index);
            let get_key = String(row.get_action_index);
            if(matches_by_index.has(give_key)) matches_by_index.get(give_key).push(row);
            if(get_key !== give_key && matches_by_index.has(get_key)) matches_by_index.get(get_key).push(row);
        }

        return candidates.map(candidate => {
            let key = String(candidate.action_index);
            let row = orders_by_index.get(key);
            if(!row || (candidate.coin && row.get_coin !== candidate.coin))
                return false;
            let order = orderFromRow(this, row);
            let amounts = openingAmounts(openings_by_index.get(key));
            for(let match of matches_by_index.get(key))
                subtractMatch(this, candidate.action_index, amounts, match);
            return applyOrderState(this, order, edits_by_index.get(key), amounts);
        });
    },

    // Return order edit information for given action_index
    async getOrderEdits(action_index){
        // Define empty edit object
        let edit = emptyOrderEdit();
        let query  = `SELECT 
                        o.expiration,
                        o.allow_list,
                        o.block_list
                    FROM 
                        order_edits o
                        INNER JOIN index_statuses s ON (s.id=o.status_id)
                    WHERE 
                        o.order_action_index=? AND
                        s.status=?
                    ORDER BY
                        o.action_index ASC`;
        let args  = [action_index, 'valid'];
        let results = await this.doQuery(query, args);
        if(results.length > 0){
            for(let row of results)
                applyEditRow(this, edit, row);
        }
        return edit;
    },

    // Handle getting total amounts remaining for a given order
    async getOrderAmountsRemaining(action_index){
        // Placeholders for amount escrowed and amount matched
        let give_coin_id   = 0,
            give_tick_id   = 0,
            give_remaining = 0,
            get_coin_id    = 0,
            get_tick_id    = 0,
            get_remaining  = 0;
        // Get initial amounts from the orders table
        let query  = ORDER_OPENING_AMOUNTS_SQL;
        let args  = [action_index, 'valid'];
        let results = await this.doQuery(query, args);
        if(results.length > 0){
            let info = results[0];
            give_coin_id   = info.give_coin_id;
            give_tick_id   = info.give_tick_id;
            [give_remaining, get_remaining] = openingAmounts(info);
            get_coin_id    = info.get_coin_id;
            get_tick_id    = info.get_tick_id;
        }
        // Lookup amounts matched in order_matches
        query = `SELECT
                    m.give_action_index,
                    m.get_action_index,
                    m.give_amount,
                    m.get_amount
                FROM
                    order_matches m
                    INNER JOIN index_statuses s ON (s.id=m.status_id)
                WHERE
                    (m.give_action_index=? OR m.get_action_index=?) AND
                    s.status IN (?, ?)
                ORDER BY action_index ASC`;
        args = [action_index, action_index, 'valid', 'pending_coinpay'];
        results = await this.doQuery(query, args);
        if(results.length > 0){
            // Loop through each order match and deduct amount from remaining
            let amounts = [give_remaining, get_remaining];
            for(let row of results)
                subtractMatch(this, action_index, amounts, row);
            [give_remaining, get_remaining] = amounts;
        }
        return [give_remaining, get_remaining];
    },

    // Return the SWEEP DESTINATION address if the most recent 'cancelling' status
    // row on the given order_action_index was triggered by a SWEEP, else null.
    // Used by coinpay.js / coinpay_expire.js to route residual escrow (or ownership)
    // to the sweeper's DESTINATION rather than the order's original SOURCE.
    async getOrderSweepDestination(order_action_index){
        let address = null;
        let query = `SELECT
                        a1.address
                    FROM
                        order_statuses    s1
                        INNER JOIN index_statuses   s2 ON (s2.id=s1.status_id)
                        INNER JOIN sweeps           sw ON (sw.action_index=s1.action_index)
                        INNER JOIN index_statuses   s3 ON (s3.id=sw.status_id)
                        INNER JOIN index_addresses  a1 ON (a1.id=sw.destination_id)
                    WHERE
                        s1.order_action_index=? AND
                        s2.status='cancelling' AND
                        s3.status='valid'
                    ORDER BY
                        s1.action_index DESC
                    LIMIT 1`;
        let results = await this.doQuery(query, [order_action_index]);
        if(results.length > 0)
            address = results[0].address;
        return address;
    },

};
