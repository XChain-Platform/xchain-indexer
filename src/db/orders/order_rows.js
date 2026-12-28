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
 * XChain Indexer - Database mixin part: orders (order rows)
 *
 * The writes to orders and to the per-order statuses, expiries, edits and cancels.
 * A part of the orders mixin: src/db/orders/index.js merges it into the one method set that
 * db/index.js installs onto Database.prototype, so call sites stay this.db.<method>().
 *
 ********************************************************************/

const MATCH_PRICE_KEY_LENGTH = 320;
const MATCH_PRICE_EXPONENT_WIDTH = 4;
const MATCH_PRICE_DIGIT_WIDTH = MATCH_PRICE_KEY_LENGTH - MATCH_PRICE_EXPONENT_WIDTH;
const MATCH_PRICE_EXPONENT_BIAS = 1000;
const MATCH_PRICE_BACKFILL_BATCH = 512;
const MATCH_PRICE_ZERO_KEY = ''.padStart(MATCH_PRICE_KEY_LENGTH, '0');

function effectiveMatchAmount(amount, ownership){
    return Number(ownership) === 1 ? '1' : amount;
}

function matchPriceKey(util, giveAmount, getAmount, giveOwnership=false, getOwnership=false){
    let numerator = effectiveMatchAmount(giveAmount, giveOwnership);
    let denominator = effectiveMatchAmount(getAmount, getOwnership);
    if(!util.bcparses(numerator) || !util.bcparses(denominator) ||
       !util.bcgt(numerator, 0) || !util.bcgt(denominator, 0))
        return MATCH_PRICE_ZERO_KEY;
    let price = util.bcstr(util.getPrice(numerator, denominator));
    if(!util.bcgt(price, 0))
        return MATCH_PRICE_ZERO_KEY;
    let [integer, fraction=''] = price.split('.');
    integer = integer.replace(/^0+/, '');
    let exponent;
    let digits;
    if(integer.length > 0){
        exponent = integer.length - 1;
        digits = integer + fraction;
    } else {
        let first = fraction.search(/[1-9]/);
        if(first < 0) return MATCH_PRICE_ZERO_KEY;
        exponent = -(first + 1);
        digits = fraction.slice(first);
    }
    if(exponent + MATCH_PRICE_EXPONENT_BIAS < 0 ||
       exponent + MATCH_PRICE_EXPONENT_BIAS >= 10 ** MATCH_PRICE_EXPONENT_WIDTH)
        throw new Error('ORDER match price exponent is out of range');
    if(digits.length > MATCH_PRICE_DIGIT_WIDTH)
        throw new Error('ORDER match price precision is out of range');
    return String(exponent + MATCH_PRICE_EXPONENT_BIAS).padStart(MATCH_PRICE_EXPONENT_WIDTH, '0') +
        digits.padEnd(MATCH_PRICE_DIGIT_WIDTH, '0');
}

function orderMatchPriceKey(util, data){
    try {
        return matchPriceKey(util, data['GIVE_AMOUNT'], data['GET_AMOUNT'],
            data['GIVE_OWNERSHIP'], data['GET_OWNERSHIP']);
    } catch(e){
        return MATCH_PRICE_ZERO_KEY;
    }
}

function orderGivePriceKey(util, data){
    try {
        return matchPriceKey(util, data['GET_AMOUNT'], data['GIVE_AMOUNT'],
            data['GET_OWNERSHIP'], data['GIVE_OWNERSHIP']);
    } catch(e){
        return MATCH_PRICE_ZERO_KEY;
    }
}

// The UPDATE half of createOrder's upsert. Its column list alone would carry the method
// past the function limit, so the statement lives here, its text unchanged.

const ORDER_UPDATE_SQL = `UPDATE
                        orders
                    SET
                        give_coin_id=?,
                        give_tick_id=?,
                        give_amount=?,
                        give_ownership=?,
                        get_coin_id=?,
                        get_tick_id=?,
                        get_amount=?,
                        get_ownership=?,
                        get_address_id=?,
                        expiration=?,
                        allow_list=?,
                        block_list=?,
                        memo_id=?,
                        status_id=?,
                        payout_legs=?,
                        match_price_key=?
                    WHERE
                        action_index=?`;

// The integer wire fields an orders or order_edits row binds; a refused row fits them to
// their BIGINT UNSIGNED columns (see fitRefusedIntegerFields). Every reader of either
// table's expiration and lists selects valid edits or open orders only.
const ORDER_INTEGER_FIELDS = Object.freeze(['EXPIRATION', 'ALLOW_LIST', 'BLOCK_LIST']);

module.exports = {

    async backfillOrderMatchPriceKeys(batchSize=MATCH_PRICE_BACKFILL_BATCH){
        let limit = Number(batchSize);
        if(!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
            throw new Error('invalid ORDER match price-key backfill batch size');
        let total = 0;
        while(true){
            let rows = await this.doQuery(`SELECT
                            action_index,
                            give_amount,
                            give_ownership,
                            get_amount,
                            get_ownership
                        FROM orders
                        WHERE match_price_key IS NULL
                        ORDER BY action_index ASC
                        LIMIT ?`, [limit]);
            if(rows.length === 0) return total;
            let keyed = rows.map(row => {
                let key = orderMatchPriceKey(this.util, {
                    GIVE_AMOUNT: row.give_amount,
                    GIVE_OWNERSHIP: row.give_ownership,
                    GET_AMOUNT: row.get_amount,
                    GET_OWNERSHIP: row.get_ownership,
                });
                return [row.action_index, key];
            });
            let cases = keyed.map(() => 'WHEN ? THEN ?').join(' ');
            let marks = keyed.map(() => '?').join(', ');
            let args = keyed.flat().concat(keyed.map(pair => pair[0]));
            await this.doQuery(`UPDATE orders
                        SET match_price_key=CASE action_index ${cases} ELSE match_price_key END
                        WHERE action_index IN (${marks}) AND match_price_key IS NULL`, args);
            total += keyed.length;
        }
    },

    // Create/Update record in `orders` table
    async createOrder(data){
        data               = this.fitRefusedIntegerFields(this.normalizeDataValues(data), ORDER_INTEGER_FIELDS);
        let give_coin_id   = await this.createCoin(data['GIVE_COIN']);
        let give_tick_id   = await this.createTicker(data['GIVE_TICK']);
        let get_coin_id    = await this.createCoin(data['GET_COIN']);
        let get_tick_id    = await this.createTicker(data['GET_TICK']);
        let get_address_id = await this.createAddress(data['GET_ADDRESS']);
        let memo_id        = await this.createMemo(data['MEMO']);
        let status_id      = await this.createStatus(data['STATUS']);
        let action_index   = data['ACTION_INDEX'];
        let give_amount    = data['GIVE_AMOUNT'];
        let get_amount     = data['GET_AMOUNT'];
        let give_ownership = (data['GIVE_OWNERSHIP']==1) ? 1 : 0;
        let get_ownership  = (data['GET_OWNERSHIP']==1)  ? 1 : 0;
        let expiration     = data['EXPIRATION'];
        let allow_list     = data['ALLOW_LIST'];
        let block_list     = data['BLOCK_LIST'];
        // Programmable policy: JSON [{to,bps}] royalty/fee split of the seller's proceeds (set as a
        // string by the handler from the create-side guard's payoutLegs; NULL = no split).
        let payout_legs    = (this.util.isNull(data['PAYOUT_LEGS'])) ? null : String(data['PAYOUT_LEGS']);
        let match_price_key = orderMatchPriceKey(this.util, data);
        // Check if record already exists for this order
        let query  = `SELECT
                            action_index
                        FROM
                            orders
                        WHERE
                            action_index=?`;
        let args = [action_index];
        let exists = false;
        let results = await this.doQuery(query, args);
        if(results.length > 0)
            exists = true;
        if(exists){
            // UPDATE record
            query = ORDER_UPDATE_SQL;
            args = [give_coin_id, give_tick_id, give_amount, give_ownership, get_coin_id, get_tick_id, get_amount, get_ownership, get_address_id, expiration, allow_list, block_list, memo_id, status_id, payout_legs, match_price_key, action_index];
        } else {
            // INSERT record
            query = `INSERT INTO orders (give_coin_id, give_tick_id, give_amount, give_ownership, get_coin_id, get_tick_id, get_amount, get_ownership, get_address_id, expiration, allow_list, block_list, memo_id, status_id, payout_legs, match_price_key, action_index) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
            args = [give_coin_id, give_tick_id, give_amount, give_ownership, get_coin_id, get_tick_id, get_amount, get_ownership, get_address_id, expiration, allow_list, block_list, memo_id, status_id, payout_legs, match_price_key, action_index];
        }
        results = await this.doQuery(query, args);
    },

    // Create/Update record in `order_statuses` table
    // @param {action_index}      integer Action index of action
    // @param {order_action_tick} integer Action index of order
    // @param {status}            string  Status of the referenced order (open/complete/cancelled/expired)
    async createOrderStatus(action_index, order_action_index, status){
        // Normalize data
        let status_id = await this.createStatus(status);
        // Check if record already exists for this in order_statuses table
        let query  = `SELECT
                            action_index
                        FROM
                            order_statuses
                        WHERE
                            action_index=? AND
                            order_action_index=?`;
        let args = [action_index, order_action_index];
        let exists = false;
        let results = await this.doQuery(query, args);
        if(results.length > 0)
            exists = true;
        if(exists){
            // UPDATE record
            query = `UPDATE
                        order_statuses
                    SET
                        status_id=?
                    WHERE 
                        action_index=? AND
                        order_action_index=?`;
        } else {
            // INSERT record
            query = `INSERT INTO order_statuses (status_id, action_index, order_action_index) values (?, ?, ?)`;
        }
        args    = [status_id, action_index, order_action_index];
        results = await this.doQuery(query, args);
    },

    // Create/Update record in `order_expires` table
    // @param {action_index}      integer Action index of action
    // @param {order_action_tick} integer Action index of order
    // @param {status}            string  Status of the expire (valid/invalid)
    async createOrderExpire(action_index, order_action_index, status){
        // Normalize data
        let status_id = await this.createStatus(status);
        // Check if record already exists for this in order_expires table
        let query  = `SELECT
                            action_index
                        FROM
                            order_expires
                        WHERE
                            action_index=? AND
                            order_action_index=?`;
        let args = [action_index, order_action_index];
        let exists = false;
        let results = await this.doQuery(query, args);
        if(results.length > 0)
            exists = true;
        if(exists){
            // UPDATE record
            query = `UPDATE
                        order_expires
                    SET
                        status_id=?
                    WHERE 
                        action_index=? AND
                        order_action_index=?`;
        } else {
            // INSERT record
            query = `INSERT INTO order_expires (status_id, action_index, order_action_index) values (?, ?, ?)`;
        }
        args    = [status_id, action_index, order_action_index];
        results = await this.doQuery(query, args);
    },

    // Create/Update record in `order_edits` table
    async createOrderEdit(data){
        data                   = this.fitRefusedIntegerFields(this.normalizeDataValues(data), ORDER_INTEGER_FIELDS);
        let memo_id            = await this.createMemo(data['MEMO']);
        let status_id          = await this.createStatus(data['STATUS']);
        let action_index       = data['ACTION_INDEX'];
        let order_action_index = data['ORDER_ACTION_INDEX'];
        let expiration         = data['EXPIRATION'];
        let allow_list         = data['ALLOW_LIST'];
        let block_list         = data['BLOCK_LIST'];
        // Check if record already exists for this order_edits
        let query  = `SELECT
                            action_index
                        FROM
                            order_edits
                        WHERE
                            action_index=?`;
        let args = [action_index];
        let exists = false;
        let results = await this.doQuery(query, args);
        if(results.length > 0)
            exists = true;
        if(exists){
            // UPDATE record
            query = `UPDATE
                        order_edits
                    SET
                        expiration=?,
                        allow_list=?,
                        block_list=?,
                        memo_id=?,
                        status_id=?,
                        order_action_index=?
                    WHERE 
                        action_index=?`;
        } else {
            // INSERT record
            query = `INSERT INTO order_edits (expiration, allow_list, block_list, memo_id, status_id, order_action_index, action_index) values (?, ?, ?, ?, ?, ?, ?)`;
        }
        args    = [expiration, allow_list, block_list, memo_id, status_id, order_action_index, action_index];
        results = await this.doQuery(query, args);
    },

    // Create/Update record in `order_cancels` table
    async createOrderCancel(data){
        data                  = this.normalizeDataValues(data);
        let memo_id           = await this.createMemo(data['MEMO']);
        let status_id         = await this.createStatus(data['STATUS']);
        let action_index      = data['ACTION_INDEX'];
        let order_action_index = data['ORDER_ACTION_INDEX'];
        // Check if record already exists for this swap_cancel
        let query  = `SELECT
                            action_index
                        FROM
                            order_cancels
                        WHERE
                            action_index=?`;
        let args = [action_index];
        let exists = false;
        let results = await this.doQuery(query, args);
        if(results.length > 0)
            exists = true;
        if(exists){
            // UPDATE record
            query = `UPDATE
                        order_cancels
                    SET
                        memo_id=?,
                        status_id=?,
                        order_action_index=?
                    WHERE 
                        action_index=?`;
        } else {
            // INSERT record
            query = `INSERT INTO order_cancels (memo_id, status_id, order_action_index, action_index) values (?, ?, ?, ?)`;
        }
        args    = [memo_id, status_id, order_action_index, action_index];
        results = await this.doQuery(query, args);
    },

};

// Keep pure key helpers available to the matching reader without installing them as
// Database methods when orders/index.js merges this mixin with Object.assign.
Object.defineProperties(module.exports, {
    MATCH_PRICE_KEY_LENGTH: { value: MATCH_PRICE_KEY_LENGTH },
    matchPriceKey: { value: matchPriceKey },
    orderMatchPriceKey: { value: orderMatchPriceKey },
    orderGivePriceKey: { value: orderGivePriceKey },
});
