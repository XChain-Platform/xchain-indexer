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
 * Source writers covered by collect:
 *   src/db/swaps/swap_rows.js: createSwap, createSwapStatus
 *   src/db/swaps/swap_info.js: createSwapEdit
 *   src/db/swaps/swap_matches.js: createSwapMatch
 *
 *********************************************************************/

'use strict';

const { applyMembers, readCounts, setCounts } = require('../store.js');

const LIVE_STATES = new Set(['open', 'cancelling', 'expiring', 'complete', 'cancelled', 'expired']);

function marks(length){
    return new Array(length).fill('?').join(',');
}

function unique(values){
    return Array.from(new Set((values || []).filter(value => value != null).map(String)))
        .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
}

function value(row, snake, camel){
    return row && row[snake] != null ? row[snake] : row && row[camel] != null ? row[camel] : null;
}

function pairDescriptor(row){
    return {
        give_coin_id: value(row, 'give_coin_id', 'giveCoinId'),
        give_tick_id: value(row, 'give_tick_id', 'giveTickId'),
        get_coin_id: value(row, 'get_coin_id', 'getCoinId'),
        get_tick_id: value(row, 'get_tick_id', 'getTickId')
    };
}

function part(valueToUse){
    return valueToUse == null ? '' : String(valueToUse);
}

function orderedPair(row){
    const giveCoin = part(row.give_coin);
    const giveTick = part(row.give_tick);
    const getCoin = part(row.get_coin);
    const getTick = part(row.get_tick);
    const give = {
        name: row.give_tick == null ? giveCoin : giveTick,
        coin: giveCoin,
        tick: giveTick
    };
    const get = {
        name: row.get_tick == null ? getCoin : getTick,
        coin: getCoin,
        tick: getTick
    };
    const giveFirst = give.name < get.name || (give.name === get.name && give.coin <= get.coin);
    return giveFirst ? [give, get] : [get, give];
}

function pairBucket(row){
    const [a, b] = orderedPair(row);
    return [a.coin, a.tick, b.coin, b.tick].join('\t');
}

function swapState(row){
    if(String(row.create_status || '') !== 'valid') return 'invalid';
    const latest = String(row.latest_status || '');
    return LIVE_STATES.has(latest) ? latest : 'unknown';
}

function swapMember(row){
    const state = swapState(row);
    return {
        state,
        buckets: ['swap_state:' + state, 'total:swaps', 'swap_pair:' + pairBucket(row)].join('\n')
    };
}

function matchMember(){
    return { state: null, buckets: 'total:swap_matches' };
}

function normalizePairs(pairs){
    if(Array.isArray(pairs)) return pairs;
    return Object.keys(pairs || {}).map(entityId => Object.assign({ entity_id: entityId }, pairs[entityId]));
}

function normalizeKeys(keys){
    if(Array.isArray(keys)) return { swaps: unique(keys), matches: [], pairs: [] };
    return {
        swaps: unique(keys && keys.swaps),
        matches: unique(keys && keys.matches),
        pairs: normalizePairs(keys && keys.pairs)
    };
}

function pairMap(pairs){
    const result = new Map();
    for(const row of pairs || []){
        const entityId = value(row, 'entity_id', 'entityId');
        if(entityId != null) result.set(String(entityId), pairDescriptor(row));
    }
    return result;
}

async function collect(db, from, to){
    const sql = `SELECT DISTINCT
                        touched.kind,
                        touched.entity_id,
                        m.give_coin_id,
                        m.give_tick_id,
                        m.get_coin_id,
                        m.get_tick_id
                    FROM (
                        SELECT 'swap' AS kind, m.action_index AS entity_id
                        FROM swaps m
                        INNER JOIN actions a ON (a.action_index=m.action_index)
                        WHERE a.block_index BETWEEN ? AND ?
                        UNION ALL
                        SELECT 'swap' AS kind, s.swap_action_index AS entity_id
                        FROM swap_statuses s
                        INNER JOIN actions a ON (a.action_index=s.action_index)
                        WHERE a.block_index BETWEEN ? AND ?
                        UNION ALL
                        SELECT 'swap' AS kind, e.swap_action_index AS entity_id
                        FROM swap_edits e
                        INNER JOIN actions a ON (a.action_index=e.action_index)
                        WHERE a.block_index BETWEEN ? AND ?
                        UNION ALL
                        SELECT 'match' AS kind, p.action_index AS entity_id
                        FROM swap_matches p
                        INNER JOIN actions a ON (a.action_index=p.action_index)
                        WHERE a.block_index BETWEEN ? AND ?
                    ) touched
                    LEFT JOIN swaps m ON (touched.kind='swap' AND m.action_index=touched.entity_id)
                    ORDER BY touched.kind ASC, touched.entity_id ASC`;
    const rows = await db.doQueryStrict(sql, [from, to, from, to, from, to, from, to]);
    const swaps = [];
    const matches = [];
    const pairs = {};
    for(const row of rows){
        const entityId = String(row.entity_id);
        if(row.kind === 'match') matches.push(entityId);
        else {
            swaps.push(entityId);
            pairs[entityId] = pairDescriptor(row);
        }
    }
    return { swaps: unique(swaps), matches: unique(matches), pairs };
}

async function readMembers(db, scope, ids){
    if(ids.length === 0) return new Map();
    const rows = await db.doQueryStrict(
        'SELECT entity_id, state, buckets FROM stats_members WHERE scope=? AND entity_id IN (' +
            marks(ids.length) + ') ORDER BY entity_id ASC',
        [scope].concat(ids));
    return new Map(rows.map(row => [String(row.entity_id), {
        state: row.state == null ? null : String(row.state),
        buckets: String(row.buckets)
    }]));
}

async function loadSwaps(db, ids){
    if(ids.length === 0) return [];
    const sql = `SELECT
                        m.action_index,
                        m.give_coin_id,
                        m.give_tick_id,
                        m.get_coin_id,
                        m.get_tick_id,
                        gc.coin AS give_coin,
                        gt.tick AS give_tick,
                        xc.coin AS get_coin,
                        xt.tick AS get_tick,
                        cs.status AS create_status,
                        ls.status AS latest_status
                    FROM swaps m
                    INNER JOIN actions a ON (a.action_index=m.action_index)
                    INNER JOIN transactions t ON (t.tx_index=a.tx_index)
                    INNER JOIN blocks b ON (b.block_index=t.block_index)
                    LEFT JOIN index_coins gc ON (gc.id=m.give_coin_id)
                    LEFT JOIN index_tickers gt ON (gt.id=m.give_tick_id)
                    LEFT JOIN index_coins xc ON (xc.id=m.get_coin_id)
                    LEFT JOIN index_tickers xt ON (xt.id=m.get_tick_id)
                    LEFT JOIN index_statuses cs ON (cs.id=m.status_id)
                    LEFT JOIN (
                        SELECT ss.swap_action_index, MAX(ss.action_index) AS last_action_index
                        FROM swap_statuses ss
                        WHERE ss.swap_action_index IN (` + marks(ids.length) + `)
                        GROUP BY ss.swap_action_index
                    ) last_ss ON (last_ss.swap_action_index=m.action_index)
                    LEFT JOIN swap_statuses ss ON (ss.swap_action_index=last_ss.swap_action_index AND ss.action_index=last_ss.last_action_index)
                    LEFT JOIN index_statuses ls ON (ls.id=ss.status_id)
                    WHERE m.action_index IN (` + marks(ids.length) + `)
                    ORDER BY m.action_index ASC`;
    return db.doQueryStrict(sql, ids.concat(ids));
}

async function loadMatches(db, ids){
    if(ids.length === 0) return [];
    // getSwapMatches count: actions and blocks INNER, transactions LEFT (xchain-explorer src/db/readers/action_lists/swaps.js).
    const sql = `SELECT m.action_index
                    FROM swap_matches m
                    INNER JOIN actions a ON (a.action_index=m.action_index)
                    INNER JOIN blocks b ON (b.block_index=a.block_index)
                    WHERE m.action_index IN (` + marks(ids.length) + `)
                    ORDER BY m.action_index ASC`;
    return db.doQueryStrict(sql, ids);
}

function memberPairBucket(member){
    if(!member) return null;
    for(const line of member.buckets.split('\n'))
        if(line.startsWith('swap_pair:')) return line.slice('swap_pair:'.length);
    return null;
}

function memberRows(ids, rows, build){
    const found = new Map(rows.map(row => [String(row.action_index), row]));
    const result = {};
    for(const id of ids) result[id] = found.has(id) ? build(found.get(id)) : null;
    return result;
}

function appendIds(target, rows, fields){
    for(const row of rows){
        for(const field of fields){
            const id = row[field];
            if(id != null) target.add(String(id));
        }
    }
}

async function newestPairIndexes(db, descriptors, buckets){
    const tickIds = new Set();
    const coinIds = new Set();
    appendIds(tickIds, descriptors, ['give_tick_id', 'get_tick_id']);
    appendIds(coinIds, descriptors, ['give_coin_id', 'get_coin_id']);
    const ticks = Array.from(tickIds);
    const coins = Array.from(coinIds);
    const conditions = [];
    const args = [];
    if(ticks.length > 0){
        conditions.push('m.give_tick_id IN (' + marks(ticks.length) + ')');
        args.push(...ticks);
        conditions.push('m.get_tick_id IN (' + marks(ticks.length) + ')');
        args.push(...ticks);
    }
    if(coins.length > 0){
        conditions.push('m.give_coin_id IN (' + marks(coins.length) + ')');
        args.push(...coins);
        conditions.push('m.get_coin_id IN (' + marks(coins.length) + ')');
        args.push(...coins);
    }
    if(conditions.length === 0) throw new Error('Cannot restore swap pair last_index without pair ids');
    const sql = `SELECT
                        m.give_coin_id,
                        m.give_tick_id,
                        m.get_coin_id,
                        m.get_tick_id,
                        gc.coin AS give_coin,
                        gt.tick AS give_tick,
                        xc.coin AS get_coin,
                        xt.tick AS get_tick,
                        MAX(m.action_index) AS last_index
                    FROM swaps m
                    INNER JOIN actions a ON (a.action_index=m.action_index)
                    INNER JOIN transactions t ON (t.tx_index=a.tx_index)
                    INNER JOIN blocks b ON (b.block_index=t.block_index)
                    LEFT JOIN index_coins gc ON (gc.id=m.give_coin_id)
                    LEFT JOIN index_tickers gt ON (gt.id=m.give_tick_id)
                    LEFT JOIN index_coins xc ON (xc.id=m.get_coin_id)
                    LEFT JOIN index_tickers xt ON (xt.id=m.get_tick_id)
                    WHERE (` + conditions.join(' OR ') + `)
                    GROUP BY m.give_coin_id, m.give_tick_id, m.get_coin_id, m.get_tick_id,
                        gc.coin, gt.tick, xc.coin, xt.tick
                    ORDER BY m.give_coin_id ASC, m.give_tick_id ASC, m.get_coin_id ASC, m.get_tick_id ASC`;
    const rows = await db.doQueryStrict(sql, args);
    const newest = new Map();
    for(const row of rows){
        const bucket = pairBucket(row);
        if(!buckets.has(bucket)) continue;
        const prior = newest.get(bucket);
        if(prior == null || BigInt(String(row.last_index)) > BigInt(prior))
            newest.set(bucket, String(row.last_index));
    }
    return newest;
}

async function repairPairs(db, block, oldMembers, nextMembers, descriptorsById){
    const possible = new Map();
    for(const [id, oldMember] of oldMembers){
        const oldBucket = memberPairBucket(oldMember);
        const nextBucket = memberPairBucket(nextMembers[id]);
        if(oldBucket == null || oldBucket === nextBucket || !descriptorsById.has(id)) continue;
        possible.set(oldBucket, { id, descriptor: descriptorsById.get(id) });
    }
    if(possible.size === 0) return;
    const counts = await readCounts(db, 'swap_pair', Array.from(possible.keys()));
    const stale = new Map();
    for(const [bucket, candidate] of possible){
        const count = counts.get(bucket);
        if(count && BigInt(count.lastIndex) === BigInt(candidate.id)) stale.set(bucket, { count, descriptor: candidate.descriptor });
    }
    if(stale.size === 0) return;
    const newest = await newestPairIndexes(db,
        Array.from(stale.values(), item => item.descriptor), new Set(stale.keys()));
    const rows = [];
    for(const [bucket, item] of stale){
        if(!newest.has(bucket)) throw new Error('Cannot restore swap pair last_index for ' + bucket);
        rows.push({ bucket, value: item.count.value, lastIndex: newest.get(bucket) });
    }
    await setCounts(db, 'swap_pair', rows, block);
}

async function apply(db, keys, ctx){
    const requested = normalizeKeys(keys);
    const block = ctx && ctx.asOfBlock != null ? ctx.asOfBlock : 0;
    const oldSwaps = await readMembers(db, 'swap', requested.swaps);
    const swapRows = await loadSwaps(db, requested.swaps);
    const nextSwaps = memberRows(requested.swaps, swapRows, swapMember);
    await applyMembers(db, 'swap', nextSwaps, block);

    const matchRows = await loadMatches(db, requested.matches);
    await applyMembers(db, 'swap_match', memberRows(requested.matches, matchRows, matchMember), block);

    await repairPairs(db, block, oldSwaps, nextSwaps, pairMap(requested.pairs));
}

function batchPairs(rows){
    const pairs = {};
    for(const row of rows) pairs[String(row.action_index)] = pairDescriptor(row);
    return pairs;
}

async function backfillBatch(db, cursor, limit){
    const numericCursor = BigInt(String(cursor || 0));
    if(numericCursor >= 0n){
        const rows = await db.doQueryStrict(
            'SELECT action_index, give_coin_id, give_tick_id, get_coin_id, get_tick_id FROM swaps ' +
                'WHERE action_index>? ORDER BY action_index ASC LIMIT ?',
            [numericCursor.toString(), limit]);
        return {
            keys: { swaps: rows.map(row => String(row.action_index)), matches: [], pairs: batchPairs(rows) },
            nextCursor: rows.length === limit ? String(rows[rows.length - 1].action_index) : '-1',
            done: false
        };
    }
    const after = (-numericCursor - 1n).toString();
    const rows = await db.doQueryStrict(
        'SELECT action_index FROM swap_matches WHERE action_index>? ORDER BY action_index ASC LIMIT ?',
        [after, limit]);
    return {
        keys: { swaps: [], matches: rows.map(row => String(row.action_index)), pairs: {} },
        nextCursor: rows.length > 0 ? String(-(BigInt(String(rows[rows.length - 1].action_index)) + 1n)) : String(cursor),
        done: rows.length < limit
    };
}

async function keysFromDump(table, rows){
    const result = { swaps: [], matches: [], pairs: {} };
    for(const row of rows || []){
        if(table === 'swap_matches') result.matches.push(String(row.action_index));
        else if(table === 'swaps'){
            const id = String(row.action_index);
            result.swaps.push(id);
            result.pairs[id] = pairDescriptor(row);
        }
        else if(table === 'swap_statuses' || table === 'swap_edits')
            result.swaps.push(String(row.swap_action_index));
    }
    result.swaps = unique(result.swaps);
    result.matches = unique(result.matches);
    return result;
}

module.exports = {
    mode: 'recompute',
    tables: ['swaps', 'swap_statuses', 'swap_edits', 'swap_matches'],
    scopes: ['swap', 'swap_match', 'swap_state', 'swap_pair', 'total'],
    collect,
    apply,
    backfillBatch,
    keysFromDump
};
