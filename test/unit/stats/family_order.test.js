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
 *********************************************************************/

'use strict';

const assert = require('assert');

const engine = require('../../../src/stats/engine.js');
const family = require('../../../src/stats/families/order.js');
const { makeMigrationDb } = require('../../helpers/sqlMigrationDb.js');

const TABLES = [
    'blocks.sql', 'actions.sql', 'index_statuses.sql', 'orders.sql',
    'order_statuses.sql', 'order_matches.sql', 'coinpay_statuses.sql',
    'stats_counts.sql', 'stats_members.sql'
];
const MONDAY = Date.UTC(2026, 0, 5) / 1000;
const STATUS = Object.freeze({
    valid: 1, open: 2, complete: 3, cancelled: 4, expired: 5,
    pending_coinpay: 6, fulfilled: 7, invalid_funds: 8, rejected: 9
});

function makeVenue(){
    const sql = makeMigrationDb(TABLES);
    let statements = 0;
    const db = {
        async doQueryStrict(text, args){
            statements += 1;
            const statement = sql.db.prepare(text);
            if(/^\s*(SELECT|WITH)\b/i.test(text))
                return statement.all(...(args || [])).map(row => Object.assign({}, row));
            statement.run(...(args || []));
            return [];
        }
    };
    for(const [status, id] of Object.entries(STATUS))
        sql.insert('index_statuses', { id, status: status === 'invalid_funds' ? 'invalid: insufficient funds' : status });
    return { db, sql, statements: () => statements, reset(){ statements = 0; } };
}

function addBlock(venue, block){
    venue.sql.insert('blocks', { block_index: block, block_time: MONDAY + ((block - 1) * 86400) });
}

function addAction(venue, actionIndex, block){
    venue.sql.insert('actions', { action_index: actionIndex, block_index: block, action_id: 1 });
}

function addOrder(venue, actionIndex, statusId){
    venue.sql.insert('orders', {
        action_index: actionIndex, give_ownership: 0, get_ownership: 0, status_id: statusId
    });
}

function addOrderStatus(venue, actionIndex, orderActionIndex, statusId){
    venue.sql.insert('order_statuses', {
        action_index: actionIndex, order_action_index: orderActionIndex, status_id: statusId
    });
}

function addMatch(venue, actionIndex, settlementType, statusId){
    venue.sql.insert('order_matches', {
        action_index: actionIndex,
        give_action_index: 10,
        give_coin_id: 1,
        give_amount: '1',
        get_action_index: 20,
        get_coin_id: 1,
        get_amount: '1',
        settlement_type: settlementType,
        status_id: statusId
    });
}

function addCoinpayStatus(venue, actionIndex, matchActionIndex, statusId){
    venue.sql.insert('coinpay_statuses', {
        action_index: actionIndex, coinpay_action_index: matchActionIndex, status_id: statusId
    });
}

function seedBlock(venue, block){
    addBlock(venue, block);
    if(block === 1){
        addAction(venue, 10, block);
        addOrder(venue, 10, STATUS.valid);
        addOrderStatus(venue, 10, 10, STATUS.open);
    }
    if(block === 2){
        addAction(venue, 20, block);
        addOrder(venue, 20, STATUS.invalid_funds);
        addAction(venue, 21, block);
        addMatch(venue, 21, 'coinpay', STATUS.pending_coinpay);
        addCoinpayStatus(venue, 21, 21, STATUS.pending_coinpay);
    }
    if(block === 3){
        addAction(venue, 30, block);
        addOrder(venue, 30, STATUS.rejected);
        addAction(venue, 31, block);
        addMatch(venue, 31, 'coinpay', STATUS.pending_coinpay);
        addCoinpayStatus(venue, 31, 31, STATUS.pending_coinpay);
    }
    if(block === 4){
        addAction(venue, 40, block);
        addCoinpayStatus(venue, 40, 21, STATUS.expired);
    }
    if(block === 5){
        addAction(venue, 50, block);
        addMatch(venue, 50, 'instant', STATUS.valid);
    }
    if(block === 6){
        addAction(venue, 60, block);
        addCoinpayStatus(venue, 60, 31, STATUS.fulfilled);
        venue.sql.db.prepare('UPDATE order_matches SET status_id=? WHERE action_index=?')
            .run(STATUS.valid, 31);
        addOrderStatus(venue, 60, 10, STATUS.cancelled);
        addOrderStatus(venue, 60, 10, STATUS.complete);
    }
}

function seedThrough(venue, lastBlock){
    for(let block = 1; block <= lastBlock; block += 1) seedBlock(venue, block);
    addOrder(venue, 998, STATUS.valid);
    addMatch(venue, 999, 'instant', STATUS.valid);
}

async function backfill(venue, limit){
    let cursor = '0';
    while(true){
        const batch = await family.backfillBatch(venue.db, cursor, limit);
        await family.apply(venue.db, batch.keys, { asOfBlock: 6, backfill: true });
        if(batch.done) return;
        cursor = String(batch.nextCursor);
    }
}

function snapshot(venue){
    const counts = venue.sql.rows(
        "SELECT scope, bucket, value FROM stats_counts WHERE scope != 'meta' ORDER BY scope, bucket"
    ).map(row => ({
        scope: row.scope, bucket: row.bucket, value: String(row.value)
    }));
    const members = venue.sql.rows(
        'SELECT scope, entity_id, state, buckets FROM stats_members ORDER BY scope, entity_id'
    ).map(row => ({
        scope: row.scope, entity_id: Number(row.entity_id), state: row.state, buckets: row.buckets
    }));
    return { counts, members };
}

function countMap(venue, scope){
    return new Map(venue.sql.rows(
        'SELECT bucket, value FROM stats_counts WHERE scope=? ORDER BY bucket', [scope]
    ).map(row => [row.bucket, Number(row.value)]));
}

async function liveChain(lastBlock){
    const venue = makeVenue();
    for(let block = 1; block <= lastBlock; block += 1){
        seedBlock(venue, block);
        await engine.refreshForBlock(venue.db, block, { families: [Object.assign({ name: 'order' }, family)] });
    }
    addOrder(venue, 998, STATUS.valid);
    addMatch(venue, 999, 'instant', STATUS.valid);
    return venue;
}

describe('order stats family @regression @tier1', function(){
    it('bounds the complete invalid-order bucket to the bucket column width', async function(){
        const venue = makeVenue();
        const status = 'invalid:' + 'x'.repeat(242);
        venue.sql.insert('index_statuses', { id: 10, status });
        addBlock(venue, 1);
        addAction(venue, 10, 1);
        addOrder(venue, 10, 10);

        await family.apply(venue.db, { orders: [10], matches: [] }, { asOfBlock: 1 });

        const member = venue.sql.rows(
            "SELECT buckets FROM stats_members WHERE scope='order' AND entity_id=10"
        )[0];
        const bucket = member.buckets.split('\n').find(value => value.startsWith('order_invalid:'));
        assert.strictEqual(bucket, ('order_invalid:' + status).slice(0, 191));
        assert.strictEqual(bucket.length, 191);
        assert.ok(bucket.startsWith('order_invalid:'));
        venue.sql.close();
    });

    it('makes block refresh equal backfill and classifies tied and coinpay states once', async function(){
        const live = await liveChain(6);
        const rebuilt = makeVenue();
        seedThrough(rebuilt, 6);
        await backfill(rebuilt, 2);

        assert.deepStrictEqual(snapshot(live), snapshot(rebuilt));
        const states = countMap(rebuilt, 'order_state');
        assert.deepStrictEqual(Object.fromEntries(states), { complete: 1, invalid: 1, unknown: 1 });
        assert.strictEqual(countMap(rebuilt, 'total').get('orders'), 3);
        assert.strictEqual(Array.from(states.values()).reduce((sum, value) => sum + value, 0), 3);
        assert.strictEqual(countMap(rebuilt, 'order_invalid').get('invalid: insufficient funds'), 1);
        assert.strictEqual(countMap(rebuilt, 'order_week').get(String(MONDAY)), 3);
        assert.deepStrictEqual(Object.fromEntries(countMap(rebuilt, 'match_bucket')), {
            coinpay_expired: 1, coinpay_settled: 1, instant_settled: 1
        });
        assert.strictEqual(countMap(rebuilt, 'total').get('order_matches'), 3);
        live.sql.close();
        rebuilt.sql.close();
    });

    it('recomputes a three-block rollback to the same shorter-chain backfill', async function(){
        const rolled = makeVenue();
        seedThrough(rolled, 6);
        await backfill(rolled, 2);
        const keys = await family.collect(rolled.db, 4, 6);

        rolled.sql.db.exec('DELETE FROM order_statuses WHERE action_index IN (40,50,60)');
        rolled.sql.db.exec('DELETE FROM coinpay_statuses WHERE action_index IN (40,50,60)');
        rolled.sql.db.exec('DELETE FROM order_matches WHERE action_index=50');
        rolled.sql.db.prepare('UPDATE order_matches SET status_id=? WHERE action_index=?')
            .run(STATUS.pending_coinpay, 31);
        rolled.sql.db.exec('DELETE FROM actions WHERE block_index BETWEEN 4 AND 6');
        rolled.sql.db.exec('DELETE FROM blocks WHERE block_index BETWEEN 4 AND 6');
        await family.apply(rolled.db, keys, { asOfBlock: 3, direction: 1 });

        const shorter = makeVenue();
        seedThrough(shorter, 3);
        await backfill(shorter, 2);
        assert.deepStrictEqual(snapshot(rolled), snapshot(shorter));
        assert.deepStrictEqual(Object.fromEntries(countMap(rolled, 'match_bucket')), { coinpay_waiting: 2 });
        assert.deepStrictEqual(Object.fromEntries(countMap(rolled, 'order_state')), {
            invalid: 1, open: 1, unknown: 1
        });
        rolled.sql.close();
        shorter.sql.close();
    });

    it('keeps apply statement count constant from 3 to 300 orders and matches', async function(){
        async function measured(size){
            const venue = makeVenue();
            addBlock(venue, 1);
            const orders = [];
            const matches = [];
            for(let index = 1; index <= size; index += 1){
                const orderId = index;
                const matchId = 1000 + index;
                addAction(venue, orderId, 1);
                addOrder(venue, orderId, STATUS.valid);
                addOrderStatus(venue, orderId, orderId, STATUS.open);
                addAction(venue, matchId, 1);
                addMatch(venue, matchId, 'instant', STATUS.valid);
                orders.push(orderId);
                matches.push(matchId);
            }
            venue.reset();
            await family.apply(venue.db, { orders, matches }, { asOfBlock: 1 });
            const statements = venue.statements();
            venue.sql.close();
            return statements;
        }
        assert.strictEqual(await measured(3), await measured(300));
    });
});
