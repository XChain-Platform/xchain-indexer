/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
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
 * Build an in-memory order, swap and dispenser book for the expiry-cap
 * late-access tests.
 *
 ********************************************************************/

'use strict';

const { DatabaseSync } = require('node:sqlite');
const expiredItems = require('../../../../../src/db/index_tables/expired_items');
const orders = require('../../../../../src/db/orders/order_info');
const swaps = require('../../../../../src/db/swaps/swap_matches');
const dispensers = require('../../../../../src/db/dispensers/dispense_matching');

// Execute the production candidate and expiry SQL without a database service. The
// default network arms the expiry cap at genesis, so low block indexes run capped.
function createBook(network = 'regtest'){
    const sql = new DatabaseSync(':memory:');
    sql.exec(`CREATE TABLE index_statuses (id INTEGER, status TEXT);
        INSERT INTO index_statuses VALUES (1, 'valid'), (2, 'open'), (3, 'expired'), (4, 'invalid');
        CREATE TABLE index_coins (id INTEGER, coin TEXT);
        INSERT INTO index_coins VALUES (1, 'BTC');
        CREATE TABLE index_addresses (id INTEGER, address TEXT);
        INSERT INTO index_addresses VALUES (1, 'X'), (2, 'Y');
        CREATE TABLE actions (action_index INTEGER, tx_index INTEGER, source_id INTEGER);
        CREATE TABLE transactions (tx_index INTEGER);
        CREATE TABLE order_matches (give_action_index INTEGER);
        CREATE TABLE lists (action_index INTEGER, type TEXT, list_action_index INTEGER, status_id INTEGER);
        CREATE TABLE list_items (action_index INTEGER, item_id INTEGER);`);
    for(const type of ['order', 'swap', 'dispenser']){
        sql.exec(`CREATE TABLE ${type}s (action_index INTEGER, expiration INTEGER, status_id INTEGER,
            give_coin_id INTEGER, get_coin_id INTEGER, give_tick_id INTEGER, get_tick_id INTEGER,
            give_amount INTEGER, get_amount INTEGER, get_address_id INTEGER, fiat_id INTEGER,
            give_ownership INTEGER DEFAULT 0, get_ownership INTEGER DEFAULT 0,
            allow_list INTEGER, block_list INTEGER);
            CREATE TABLE ${type}_statuses (action_index INTEGER, ${type}_action_index INTEGER, status_id INTEGER);
            CREATE TABLE ${type}_edits (action_index INTEGER, ${type}_action_index INTEGER,
                expiration INTEGER, allow_list INTEGER, block_list INTEGER, status_id INTEGER);`);
    }
    const queries = [];
    const db = {
        config: { NETWORK: network, COIN: 'BTC' },
        util: {
            isNull: value => value == null,
            bcnum: Number,
            bcgte: (a, b) => Number(a) >= Number(b),
            sortPriceActionIndex: rows => rows,
        },
        async doQuery(query, args){
            queries.push({ query, args });
            // SQLite requires an explicit result alias for this UNION's ORDER BY.
            let executable = query.includes('UNION ')
                ? query.replaceAll('m.action_index,', 'm.action_index AS action_index,') : query;
            executable = executable.replaceAll('COLLATE utf8_bin', 'COLLATE BINARY')
                .replaceAll("REGEXP '[1-9]'", "GLOB '*[1-9]*'");
            return sql.prepare(executable).all(...args);
        },
        async createAddress(source){ return source === 'Y' ? 2 : 1; },
        async createCoin(){ return 1; },
        async createTicker(){ return 2; },
        async getOrderInfoBatch(rows){ return rows.map(row => ({ ACTION_INDEX: row.action_index })); },
        async getSwapInfo(_coin, index){ return { ACTION_INDEX: index }; },
        async getSwapInfoPage(indexes){ return indexes.map(index => ({ ACTION_INDEX: index })); },
        async getExpiredCoinpayObligations(){ return []; },
        getExpiredItems: expiredItems.getExpiredItems,
        async isActionAllowed(){ return true; },
    };
    function seed(type, index, expiration, source = 'X'){
        const taker = source === 'Y';
        sql.prepare(`INSERT INTO ${type}s
            (action_index, expiration, status_id, give_coin_id, get_coin_id, give_tick_id,
             get_tick_id, give_amount, get_amount, get_address_id, fiat_id)
            VALUES (?, ?, 1, 1, 1, ?, ?, 1, 1, 1, NULL)`)
            .run(index, expiration, taker ? 2 : 1, taker ? 1 : 2);
        sql.prepare('INSERT INTO actions VALUES (?, ?, ?)').run(index, index, taker ? 2 : 1);
        sql.prepare('INSERT INTO transactions VALUES (?)').run(index);
        sql.prepare(`INSERT INTO ${type}_statuses VALUES (?, ?, 2)`).run(index, index);
    }
    function edit(type, index, seq, expiration, valid = true){
        sql.prepare(`INSERT INTO ${type}_edits
            (action_index, ${type}_action_index, expiration, status_id) VALUES (?, ?, ?, ?)`)
            .run(seq, index, expiration, valid ? 1 : 4);
    }
    async function candidates(type, time = 1001, height = 101){
        const data = { SOURCE: 'Y', ACTION_INDEX: 100, BLOCK_INDEX: height, BLOCK_TIME: time,
            COIN: 'BTC', COIN_TICK: 'TOKEN', COIN_DESTINATION: 'X', COIN_AMOUNT: '1' };
        const rows = type === 'order' ? await orders.findOrderMatches.call(db, data)
            : type === 'swap' ? await swaps.findSwapMatches.call(db, data)
            : await dispensers.findMatchingDispensers.call(db, data);
        return rows ? rows.map(row => typeof row === 'number' ? row : row.ACTION_INDEX) : [];
    }
    return { sql, db, seed, edit, candidates, queries, close: () => sql.close() };
}

module.exports = { createBook };
