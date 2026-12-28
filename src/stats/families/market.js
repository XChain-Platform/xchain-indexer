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
 * Market rows change through the createMarket/updateMarketInfo block path,
 * updateMarkets, and the rollback market sweeps. Replica catch-up replaces
 * markets from a full dump and reconciles this local read model afterward.
 *
 *********************************************************************/

'use strict';

const decimal = require('../decimal.js');
const { addCounts } = require('../store.js');
const { deleteStatsMarkets } = require('../rows.js');

const COUNT_SCOPE = 'total';

function marks(length){
    return new Array(length).fill('?').join(',');
}

function uniqueIds(values){
    const ids = new Map();
    for(const value of (Array.isArray(values) ? values : [])){
        if(value === null || value === undefined || value === '') continue;
        ids.set(String(value), value);
    }
    return Array.from(ids.values()).sort((left, right) => {
        const a = BigInt(String(left));
        const b = BigInt(String(right));
        return a < b ? -1 : a > b ? 1 : 0;
    });
}

function applyKeys(keys){
    if(Array.isArray(keys)) return { ids: uniqueIds(keys), absent: new Set() };
    const present = keys && Array.isArray(keys.present) ? keys.present : [];
    const absent = uniqueIds(keys && Array.isArray(keys.absent) ? keys.absent : []);
    return {
        ids: uniqueIds(present.concat(absent)),
        absent: new Set(absent.map(String))
    };
}

function fixed(value){
    return decimal.toFixed18(value === null || value === undefined || String(value).trim() === '' ? '0' : value);
}

function sourceFixed(value){
    const source = value === null || value === undefined || String(value).trim() === '' ? '0' : value;
    return decimal.quantize18(source);
}

function absolute(value){
    return decimal.cmp(value, '0') < 0 ? decimal.sub('0', value) : value;
}

function normalizedRow(row){
    // Market sources can carry 64 places while this read model stores 18. Match
    // the project's half-up decimal convention; sub-half-unit prices become unpriced.
    const price = sourceFixed(row.tick2_price);
    const volume = sourceFixed(row.tick1_24hr_volume);
    const otherVolume = sourceFixed(row.tick2_24hr_volume);
    const change = sourceFixed(row.tick2_24hr_change);
    let nativeVolume = null;
    if(String(row.tick1_id) === '0') nativeVolume = volume;
    else if(String(row.tick2_id) === '0') nativeVolume = otherVolume;
    return {
        marketId: String(row.market_id),
        priced: decimal.isPositive(price) ? 1 : 0,
        active: decimal.isPositive(volume) || decimal.isPositive(otherVolume) ? 1 : 0,
        price,
        volume,
        change,
        absChange: absolute(change),
        nativeVolume
    };
}

function priorRow(row){
    if(row.prior_market_id === null || row.prior_market_id === undefined) return null;
    return {
        marketId: String(row.prior_market_id),
        priced: Number(row.prior_priced),
        active: Number(row.prior_active),
        price: fixed(row.prior_price_num),
        volume: fixed(row.prior_volume_num),
        change: fixed(row.prior_change_num),
        absChange: fixed(row.prior_abs_change_num),
        nativeVolume: row.prior_native_volume_num === null ? null : fixed(row.prior_native_volume_num)
    };
}

function sameRow(left, right){
    if(!left || !right) return left === right;
    return left.priced === right.priced && left.active === right.active &&
        left.price === right.price && left.volume === right.volume &&
        left.change === right.change && left.absChange === right.absChange &&
        left.nativeVolume === right.nativeVolume;
}

function countValues(row){
    return {
        markets: row ? '1' : '0',
        markets_priced: row ? String(row.priced) : '0',
        markets_active: row ? String(row.active) : '0',
        markets_native_volume_24h: row && row.nativeVolume !== null ? row.nativeVolume : '0'
    };
}

function countDeltas(before, after, block){
    const oldValues = countValues(before);
    const newValues = countValues(after);
    return Object.keys(newValues).map(bucket => ({
        bucket,
        value: decimal.sub(newValues[bucket], oldValues[bucket]),
        lastIndex: block
    })).filter(row => decimal.cmp(row.value, '0') !== 0);
}

async function readRows(db, ids){
    const list = uniqueIds(ids);
    if(list.length === 0) return [];
    const wanted = marks(list.length);
    const columns = `
            m.id AS market_id,
            m.tick1_id,
            m.tick2_id,
            m.tick1_24hr_volume,
            m.tick2_price,
            m.tick2_24hr_change,
            m.tick2_24hr_volume,
            sm.market_id AS prior_market_id,
            sm.priced AS prior_priced,
            sm.active AS prior_active,
            sm.price_num AS prior_price_num,
            sm.volume_num AS prior_volume_num,
            sm.change_num AS prior_change_num,
            sm.abs_change_num AS prior_abs_change_num,
            sm.native_volume_num AS prior_native_volume_num`;
    return db.doQueryStrict(
        `SELECT ${columns}
         FROM markets m
         LEFT JOIN stats_market sm ON (sm.market_id=m.id)
         WHERE m.id IN (${wanted})
         UNION ALL
         SELECT
            NULL AS market_id,
            NULL AS tick1_id,
            NULL AS tick2_id,
            NULL AS tick1_24hr_volume,
            NULL AS tick2_price,
            NULL AS tick2_24hr_change,
            NULL AS tick2_24hr_volume,
            sm.market_id AS prior_market_id,
            sm.priced AS prior_priced,
            sm.active AS prior_active,
            sm.price_num AS prior_price_num,
            sm.volume_num AS prior_volume_num,
            sm.change_num AS prior_change_num,
            sm.abs_change_num AS prior_abs_change_num,
            sm.native_volume_num AS prior_native_volume_num
         FROM stats_market sm
         LEFT JOIN markets m ON (m.id=sm.market_id)
         WHERE sm.market_id IN (${wanted}) AND m.id IS NULL
         ORDER BY prior_market_id ASC, market_id ASC`, list.concat(list));
}

async function replaceRows(db, rows, block){
    if(rows.length === 0) return;
    const sql = 'REPLACE INTO stats_market ' +
        '(market_id, priced, active, price_num, volume_num, change_num, abs_change_num, native_volume_num, updated_block) VALUES ' +
        rows.map(() => '(?,?,?,?,?,?,?,?,?)').join(',');
    const args = [];
    for(const row of rows) args.push(
        row.marketId, row.priced, row.active, row.price, row.volume,
        row.change, row.absChange, row.nativeVolume, block || 0);
    await db.doQueryStrict(sql, args);
}

async function collect(db, from, to){
    const rows = await db.doQueryStrict(
        `SELECT DISTINCT m.id
         FROM markets m
         INNER JOIN orders o ON (
            (m.tick1_id=COALESCE(o.get_tick_id, 0) AND m.tick2_id=COALESCE(o.give_tick_id, 0)) OR
            (m.tick1_id=COALESCE(o.give_tick_id, 0) AND m.tick2_id=COALESCE(o.get_tick_id, 0))
         )
         INNER JOIN actions a ON (a.action_index=o.action_index)
         INNER JOIN index_statuses s ON (s.id=o.status_id)
         WHERE a.block_index BETWEEN ? AND ? AND s.status='valid' AND NOT EXISTS (
            SELECT 1
            FROM orders earlier
            INNER JOIN index_statuses earlier_status ON (earlier_status.id=earlier.status_id)
            WHERE earlier.action_index < o.action_index AND earlier_status.status='valid' AND (
                (COALESCE(earlier.get_tick_id, 0)=COALESCE(o.get_tick_id, 0) AND
                 COALESCE(earlier.give_tick_id, 0)=COALESCE(o.give_tick_id, 0)) OR
                (COALESCE(earlier.get_tick_id, 0)=COALESCE(o.give_tick_id, 0) AND
                 COALESCE(earlier.give_tick_id, 0)=COALESCE(o.get_tick_id, 0))
            )
         )
         ORDER BY m.id ASC`, [from, to]);
    return rows.map(row => row.id);
}

async function keysFromDump(table, rows, ctx){
    if(table !== 'markets') return null;
    const db = ctx && ctx.db;
    if(!db) throw new TypeError('market keysFromDump requires ctx.db');
    const pairs = new Map();
    for(const row of (Array.isArray(rows) ? rows : [])){
        const tick1 = String(row.tick1_id == null ? 0 : row.tick1_id);
        const tick2 = String(row.tick2_id == null ? 0 : row.tick2_id);
        pairs.set(tick1 + '\n' + tick2, [tick1, tick2]);
    }
    const pairList = Array.from(pairs.values());
    let local = [];
    if(pairList.length > 0){
        const predicates = pairList.map(() => '(tick1_id=? AND tick2_id=?)').join(' OR ');
        const args = pairList.flat();
        local = await db.doQueryStrict(
            'SELECT id, tick1_id, tick2_id FROM markets WHERE ' + predicates + ' ORDER BY id ASC', args);
    }
    const localIds = new Set(local.map(row => String(row.id)));
    const prior = await db.doQueryStrict('SELECT market_id FROM stats_market ORDER BY market_id ASC', []);
    return {
        present: uniqueIds(local.map(row => row.id)),
        absent: uniqueIds(prior.filter(row => !localIds.has(String(row.market_id)))
            .map(row => row.market_id))
    };
}

async function apply(db, ids, ctx){
    const keys = applyKeys(ids);
    const list = keys.ids;
    if(list.length === 0) return { changed: 0 };
    const source = await readRows(db, list);
    const replacements = [];
    const deletions = [];
    const deltas = [];
    for(const row of source){
        const before = priorRow(row);
        const after = keys.absent.has(String(row.prior_market_id)) ||
            row.market_id === null || row.market_id === undefined ? null : normalizedRow(row);
        if(sameRow(before, after)) continue;
        const marketId = after ? after.marketId : before.marketId;
        if(after) replacements.push(after);
        else deletions.push(marketId);
        deltas.push(...countDeltas(before, after, ctx && ctx.asOfBlock));
    }
    await deleteStatsMarkets(db, deletions);
    await replaceRows(db, replacements, ctx && ctx.asOfBlock);
    if(deltas.length > 0) await addCounts(db, COUNT_SCOPE, deltas, ctx && ctx.asOfBlock);
    return { changed: replacements.length + deletions.length };
}

async function backfillBatch(db, cursor, limit){
    const max = Math.max(1, Number(limit) || 1);
    const rows = await db.doQueryStrict(
        'SELECT id FROM markets WHERE id > ? ORDER BY id ASC LIMIT ?', [String(cursor || 0), max]);
    const keys = rows.map(row => row.id);
    return {
        keys,
        nextCursor: keys.length > 0 ? String(keys[keys.length - 1]) : String(cursor || 0),
        done: rows.length < max
    };
}

module.exports = {
    mode: 'recompute',
    tables: ['markets'],
    scopes: [COUNT_SCOPE],
    statsTables: ['stats_market'],
    collect,
    keysFromDump,
    apply,
    backfillBatch
};
