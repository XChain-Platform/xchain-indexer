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
 * ORDER writes originate in db/orders/order_rows.js (orders, statuses,
 * cancels, edits and expires), db/orders/match_rows.js (matches and their
 * in-place lifecycle status) and db/coinpays/index.js (coinpay statuses).
 * Their action callers are actions/order/settle.js, order_expire/settle.js,
 * order_match/settle.js, coinpay/index.js, coinpay/settle.js,
 * coinpay_expire.js, cross_settle/settle_leg.js and sweep/settle.js.
 * db/rollback/rederive.js also restores order_matches.status_id in place.
 *
 * Collecting the four action-indexed tables covers creates, cancel/edit/
 * expire state rows, local and cross-chain matches, coinpay fulfillment or
 * expiry, and the rollback restoration: status tables carry the affected
 * order or match id even when the base row was created in an older block.
 *
 *********************************************************************/

'use strict';

const { applyMembers } = require('../store.js');

const ORDER_RANK = Object.freeze({
    open: 1, expiring: 2, cancelling: 3, expired: 4, cancelled: 5, complete: 6
});
const COINPAY_RANK = Object.freeze({ pending_coinpay: 1, cancelled: 2, expired: 3, fulfilled: 4 });
const TABLES = Object.freeze(['orders', 'order_statuses', 'order_matches', 'coinpay_statuses']);

function marks(values){
    return new Array(values.length).fill('?').join(',');
}

function unique(values){
    return Array.from(new Set((values || []).map(String))).sort((a, b) => {
        const left = BigInt(a);
        const right = BigInt(b);
        return left < right ? -1 : left > right ? 1 : 0;
    });
}

function newer(prior, row, ranks){
    if(!prior) return row;
    const left = BigInt(String(prior.action_index));
    const right = BigInt(String(row.action_index));
    if(right !== left) return right > left ? row : prior;
    return (ranks[String(row.status)] || 0) > (ranks[String(prior.status)] || 0) ? row : prior;
}

function latestBy(rows, key, ranks){
    const found = new Map();
    for(const row of rows || []){
        const id = String(row[key]);
        found.set(id, newer(found.get(id), row, ranks));
    }
    return found;
}

function orderState(row, latest){
    const created = row.create_status == null ? '' : String(row.create_status);
    if(created.startsWith('invalid')) return 'invalid';
    if(created !== 'valid') return 'unknown';
    const status = latest && String(latest.status);
    return ORDER_RANK[status] ? status : 'unknown';
}

function timeBuckets(blockTime){
    if(blockTime == null) return [];
    const time = Number(blockTime);
    if(!Number.isFinite(time)) return [];
    const day = Math.floor(time / 86400) * 86400;
    const week = day - ((day - 345600) % 604800);
    return ['order_week:' + week, 'order_day:' + day];
}

function orderMember(row, latest){
    const state = orderState(row, latest);
    const buckets = ['order_state:' + state];
    // stats_counts.bucket is VARCHAR(191) in src/sql/stats_counts.sql.
    if(state === 'invalid') buckets.push(('order_invalid:' + String(row.create_status)).slice(0, 191));
    buckets.push(...timeBuckets(row.block_time), 'total:orders');
    return { entity_id: row.action_index, state, buckets: buckets.join('\n') };
}

function matchBucket(row, latest){
    const settlement = String(row.settlement_type || 'instant');
    const status = row.match_status == null ? '' : String(row.match_status);
    if(settlement === 'instant' && status === 'valid') return 'instant_settled';
    if(settlement !== 'coinpay' || !['valid', 'pending_coinpay'].includes(status)) return 'other';
    const rank = latest ? (COINPAY_RANK[String(latest.status)] || 0) : 0;
    if(status === 'valid' || rank === 4) return 'coinpay_settled';
    if(rank === 3 || rank === 2) return 'coinpay_expired';
    return 'coinpay_waiting';
}

function matchMember(row, latest){
    const bucket = matchBucket(row, latest);
    return {
        entity_id: row.action_index,
        state: bucket,
        buckets: 'match_bucket:' + bucket + '\ntotal:order_matches'
    };
}

async function collectTable(db, table, from, to, foreign){
    const column = foreign || 'action_index';
    const rows = await db.doQueryStrict(
        'SELECT m.' + column + ' AS entity_id FROM ' + table + ' m ' +
        'INNER JOIN actions a ON (a.action_index=m.action_index) WHERE a.block_index BETWEEN ? AND ?',
        [from, to]
    );
    return rows.map(row => row.entity_id);
}

async function collect(db, from, to){
    const orders = await collectTable(db, 'orders', from, to);
    const changedOrders = await collectTable(db, 'order_statuses', from, to, 'order_action_index');
    const matches = await collectTable(db, 'order_matches', from, to);
    const changedMatches = await collectTable(db, 'coinpay_statuses', from, to, 'coinpay_action_index');
    return { orders: unique(orders.concat(changedOrders)), matches: unique(matches.concat(changedMatches)) };
}

async function readOrders(db, ids){
    if(ids.length === 0) return [];
    return db.doQueryStrict(
        'SELECT o.action_index, b.block_time, s.status AS create_status FROM orders o ' +
        'INNER JOIN actions a ON (a.action_index=o.action_index) ' +
        'INNER JOIN blocks b ON (b.block_index=a.block_index) ' +
        'LEFT JOIN index_statuses s ON (s.id=o.status_id) ' +
        'WHERE o.action_index IN (' + marks(ids) + ')', ids
    );
}

async function readOrderStatuses(db, ids){
    if(ids.length === 0) return [];
    return db.doQueryStrict(
        'SELECT m.order_action_index, m.action_index, s.status FROM order_statuses m ' +
        'LEFT JOIN index_statuses s ON (s.id=m.status_id) ' +
        'WHERE m.order_action_index IN (' + marks(ids) + ')', ids
    );
}

async function readMatches(db, ids){
    if(ids.length === 0) return [];
    return db.doQueryStrict(
        'SELECT m.action_index, m.settlement_type, s.status AS match_status FROM order_matches m ' +
        'INNER JOIN actions a ON (a.action_index=m.action_index) ' +
        'INNER JOIN blocks b ON (b.block_index=a.block_index) ' +
        'LEFT JOIN index_statuses s ON (s.id=m.status_id) ' +
        'WHERE m.action_index IN (' + marks(ids) + ')', ids
    );
}

async function readCoinpayStatuses(db, ids){
    if(ids.length === 0) return [];
    return db.doQueryStrict(
        'SELECT m.coinpay_action_index, m.action_index, s.status FROM coinpay_statuses m ' +
        'LEFT JOIN index_statuses s ON (s.id=m.status_id) ' +
        'WHERE m.coinpay_action_index IN (' + marks(ids) + ')', ids
    );
}

function requestedMembers(ids, found, build){
    const byId = new Map(found.map(row => [String(row.action_index), row]));
    return ids.map(id => byId.has(id) ? build(byId.get(id)) : { entity_id: id, present: false });
}

async function apply(db, keys, ctx){
    const orderIds = unique(keys && keys.orders);
    const matchIds = unique(keys && keys.matches);
    const orders = await readOrders(db, orderIds);
    const statuses = latestBy(await readOrderStatuses(db, orderIds), 'order_action_index', ORDER_RANK);
    const matches = await readMatches(db, matchIds);
    const coinpays = latestBy(await readCoinpayStatuses(db, matchIds), 'coinpay_action_index', COINPAY_RANK);
    await applyMembers(db, 'order', requestedMembers(orderIds, orders,
        row => orderMember(row, statuses.get(String(row.action_index)))), ctx.asOfBlock);
    await applyMembers(db, 'order_match', requestedMembers(matchIds, matches,
        row => matchMember(row, coinpays.get(String(row.action_index)))), ctx.asOfBlock);
}

async function backfillRows(db, table, cursor, limit){
    return db.doQueryStrict('SELECT action_index FROM ' + table +
        ' WHERE action_index > ? ORDER BY action_index ASC LIMIT ?', [cursor, limit]);
}

function batchBound(lists, limit){
    const full = lists.filter(rows => rows.length === limit);
    if(full.length === 0) return null;
    return full.map(rows => String(rows[rows.length - 1].action_index)).reduce((a, b) =>
        BigInt(a) < BigInt(b) ? a : b);
}

async function backfillBatch(db, cursor, limit){
    const size = Math.max(1, Number(limit) || 1);
    const orders = await backfillRows(db, 'orders', cursor, size);
    const matches = await backfillRows(db, 'order_matches', cursor, size);
    const bound = batchBound([orders, matches], size);
    const within = rows => rows.filter(row => bound == null || BigInt(String(row.action_index)) <= BigInt(bound))
        .map(row => row.action_index);
    const keys = { orders: unique(within(orders)), matches: unique(within(matches)) };
    return bound == null ? { keys, done: true } : { keys, nextCursor: bound, done: false };
}

function keysFromDump(table, rows){
    if(table === 'orders') return { orders: unique(rows.map(row => row.action_index)), matches: [] };
    if(table === 'order_statuses')
        return { orders: unique(rows.map(row => row.order_action_index)), matches: [] };
    if(table === 'order_matches') return { orders: [], matches: unique(rows.map(row => row.action_index)) };
    if(table === 'coinpay_statuses')
        return { orders: [], matches: unique(rows.map(row => row.coinpay_action_index)) };
    return { orders: [], matches: [] };
}

module.exports = {
    mode: 'recompute',
    tables: TABLES,
    scopes: ['order', 'order_match', 'order_state', 'order_invalid', 'order_week', 'order_day', 'match_bucket', 'total'],
    collect,
    apply,
    backfillBatch,
    keysFromDump
};
