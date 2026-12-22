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

const decimal = require('../decimal.js');
const { addCounts } = require('../store.js');

function marks(length){
    return new Array(length).fill('?').join(',');
}

function later(left, right){
    return BigInt(String(left || 0)) >= BigInt(String(right || 0)) ?
        String(left || 0) : String(right || 0);
}

function addGroup(groups, day, type, count, amount, lastIndex){
    const key = String(day) + '\n' + String(type);
    const prior = groups.get(key);
    groups.set(key, {
        day: String(day),
        type: String(type),
        count: decimal.add(prior ? prior.count : '0', count),
        amount: decimal.add(prior ? prior.amount : '0', amount),
        lastIndex: prior ? later(prior.lastIndex, lastIndex) : String(lastIndex || 0)
    });
}

function grouped(groups){
    return Array.from(groups.values()).filter(row =>
        decimal.cmp(row.count, '0') !== 0 || decimal.cmp(row.amount, '0') !== 0)
        .sort((a, b) => a.day.localeCompare(b.day, undefined, { numeric: true }) ||
            a.type.localeCompare(b.type));
}

async function collect(db, from, to, ctx){
    // During a rebuild the backfill still counts every reward past the cursor, so a live or
    // rollback delta covers only the rewards up to it.
    const cursor = ctx && ctx.cursor != null ? String(ctx.cursor) : null;
    if(cursor === '0') return [];
    const groups = new Map();
    const rewards = await db.doQueryStrict(
        `SELECT FLOOR(b.block_time / 86400) AS reward_day, vr.reward_type,
                COUNT(*) AS reward_count,
                SUM(CAST(vr.amount AS DECIMAL(65,18))) AS reward_amount,
                MAX(vr.block_index) AS last_index
           FROM validator_rewards vr
           JOIN blocks b ON b.block_index = vr.block_index
          WHERE vr.block_index BETWEEN ? AND ?${cursor === null ? '' : ' AND vr.id <= ?'}
          GROUP BY FLOOR(b.block_time / 86400), vr.reward_type
          ORDER BY reward_day ASC, vr.reward_type ASC`, cursor === null ? [from, to] : [from, to, cursor]);
    for(const row of rewards)
        addGroup(groups, row.reward_day, row.reward_type, row.reward_count,
            row.reward_amount, row.last_index);

    const losers = await db.doQueryStrict(
        `SELECT id, reward_type, amount, reward_block_index, block_index
           FROM anchor_reward_reconcile_log
          WHERE block_index BETWEEN ? AND ?
          ORDER BY id ASC`, [from, to]);
    // The log does not record the deleted reward's id, so a partial rebuild cannot tell whether it
    // had counted that reward. Failing here makes the engine start the rebuild again.
    if(losers.length > 0 && cursor !== null) throw new Error('reward reconcile during a partial rebuild');
    if(losers.length > 0){
        const blockIndexes = Array.from(new Set(losers.map(row => String(row.reward_block_index))))
            .sort((a, b) => BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);
        const blocks = await db.doQueryStrict(
            `SELECT b.id, b.block_index, FLOOR(b.block_time / 86400) AS reward_day
               FROM blocks b
              WHERE b.block_index IN (` + marks(blockIndexes.length) + `)
              ORDER BY b.block_index ASC, b.id ASC`, blockIndexes);
        const days = new Map(blocks.map(row => [String(row.block_index), String(row.reward_day)]));
        for(const row of losers){
            const rewardBlock = String(row.reward_block_index);
            if(!days.has(rewardBlock))
                throw new Error('Missing reward block ' + rewardBlock + ' for reconcile log ' + row.id);
            addGroup(groups, days.get(rewardBlock), row.reward_type, '-1', '-' + String(row.amount),
                row.block_index);
        }
    }
    return grouped(groups);
}

function directed(value, direction){
    const source = String(value);
    if(Number(direction) !== -1) return source;
    return source.startsWith('-') ? source.slice(1) : '-' + source;
}

async function apply(db, rows, ctx){
    const source = Array.isArray(rows) ? rows : [];
    const direction = ctx && ctx.direction;
    const block = ctx && ctx.asOfBlock != null ? ctx.asOfBlock : 0;
    const byDayCount = [];
    const byDayAmount = [];
    const byTypeCount = [];
    const byTypeAmount = [];
    const totals = [];
    for(const row of source){
        const dayBucket = row.day + ':' + row.type;
        byDayCount.push({ bucket: dayBucket, value: directed(row.count, direction), lastIndex: row.lastIndex });
        byDayAmount.push({ bucket: dayBucket, value: directed(row.amount, direction), lastIndex: row.lastIndex });
        byTypeCount.push({ bucket: row.type, value: directed(row.count, direction), lastIndex: row.lastIndex });
        byTypeAmount.push({ bucket: row.type, value: directed(row.amount, direction), lastIndex: row.lastIndex });
        totals.push({ bucket: 'rewards', value: directed(row.count, direction), lastIndex: row.lastIndex });
    }
    await addCounts(db, 'reward_day', byDayCount, block);
    await addCounts(db, 'reward_day_amount', byDayAmount, block);
    await addCounts(db, 'reward_type_count', byTypeCount, block);
    await addCounts(db, 'reward_type_amount', byTypeAmount, block);
    await addCounts(db, 'total', totals, block);
}

async function backfillBatch(db, cursor, limit){
    const rows = await db.doQueryStrict(
        `SELECT vr.id, vr.reward_type, vr.amount, vr.block_index,
                FLOOR(b.block_time / 86400) AS reward_day
           FROM validator_rewards vr
           JOIN blocks b ON b.block_index = vr.block_index
          WHERE vr.id > ?
          ORDER BY vr.id ASC
          LIMIT ?`, [cursor || 0, limit]);
    const groups = new Map();
    for(const row of rows)
        addGroup(groups, row.reward_day, row.reward_type, '1', row.amount, row.block_index);
    return {
        keys: grouped(groups),
        nextCursor: rows.length > 0 ? String(rows[rows.length - 1].id) : String(cursor || 0),
        done: rows.length < Number(limit)
    };
}

module.exports = {
    mode: 'delta',
    tables: ['validator_rewards', 'anchor_reward_reconcile_log', 'blocks'],
    scopes: ['reward_day', 'reward_day_amount', 'reward_type_count', 'reward_type_amount', 'total'],
    collect,
    apply,
    backfillBatch
};
