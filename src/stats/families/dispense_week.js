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

const { addCounts } = require('../store.js');

const WEEK_OFFSET = 345600n;
const WEEK_SECONDS = 604800n;
const WEEK_EXPRESSION = '(b.block_time - ((b.block_time - 345600) % 604800))';

function weekBucket(blockTime){
    const time = BigInt(String(blockTime));
    return (time - ((time - WEEK_OFFSET) % WEEK_SECONDS)).toString();
}

function signed(value, direction){
    return (BigInt(String(value || 0)) * BigInt(direction < 0 ? -1 : 1)).toString();
}

function greater(left, right){
    return BigInt(String(left || 0)) >= BigInt(String(right || 0)) ? String(left || 0) : String(right || 0);
}

function groupedKeys(weekRows, buyerRows){
    const weeks = new Map();
    const buyers = new Map();

    for(const row of weekRows) weeks.set(String(row.week_start), {
        bucket: String(row.week_start),
        tries: String(row.tries),
        valid: String(row.valid || 0),
        lastIndex: '0',
        validLastIndex: '0'
    });

    for(const row of buyerRows){
        const week = weeks.get(String(row.week_start));
        if(week){
            week.lastIndex = greater(week.lastIndex, row.last_index);
            week.validLastIndex = greater(week.validLastIndex, row.valid_last_index);
        }
        if(row.buyer == null || BigInt(String(row.valid || 0)) === 0n) continue;
        const bucket = String(row.buyer);
        const prior = buyers.get(bucket);
        buyers.set(bucket, {
            bucket,
            valid: (BigInt(prior ? prior.valid : 0) + BigInt(String(row.valid))).toString(),
            lastIndex: greater(prior && prior.lastIndex, row.valid_last_index)
        });
    }

    return { weeks: Array.from(weeks.values()), buyers: Array.from(buyers.values()) };
}

async function collect(db, from, to, ctx){
    const cursor = ctx && ctx.cursor != null ? String(ctx.cursor) : null;
    const cursorClause = cursor == null ? '' : ' AND p.action_index <= ?';
    const args = [from, to];
    if(cursor != null) args.push(cursor);

    const weeks = await db.doQueryStrict(
        'SELECT ' + WEEK_EXPRESSION + " AS week_start, COUNT(*) AS tries, " +
        "SUM(CASE WHEN s.status='valid' THEN 1 ELSE 0 END) AS valid " +
        'FROM blocks b INNER JOIN actions a ON (a.block_index=b.block_index) ' +
        'INNER JOIN dispenses p ON (p.action_index=a.action_index) ' +
        'LEFT JOIN index_statuses s ON (s.id=p.status_id) ' +
        'WHERE b.block_index BETWEEN ? AND ?' + cursorClause +
        ' GROUP BY ' + WEEK_EXPRESSION,
        args
    );
    const buyers = await db.doQueryStrict(
        'SELECT ' + WEEK_EXPRESSION + ' AS week_start, p.destination_id AS buyer, ' +
        "SUM(CASE WHEN s.status='valid' THEN 1 ELSE 0 END) AS valid, " +
        'MAX(p.action_index) AS last_index, ' +
        "MAX(CASE WHEN s.status='valid' THEN p.action_index ELSE 0 END) AS valid_last_index " +
        'FROM blocks b INNER JOIN actions a ON (a.block_index=b.block_index) ' +
        'INNER JOIN dispenses p ON (p.action_index=a.action_index) ' +
        'LEFT JOIN index_statuses s ON (s.id=p.status_id) ' +
        'WHERE b.block_index BETWEEN ? AND ?' + cursorClause +
        ' GROUP BY ' + WEEK_EXPRESSION + ', p.destination_id',
        args
    );
    return groupedKeys(weeks, buyers);
}

function backfillKeys(rows){
    const weeks = new Map();
    const buyers = new Map();
    for(const row of rows){
        const bucket = weekBucket(row.block_time);
        const week = weeks.get(bucket) || {
            bucket, tries: '0', valid: '0', lastIndex: '0', validLastIndex: '0'
        };
        week.tries = (BigInt(week.tries) + 1n).toString();
        week.lastIndex = greater(week.lastIndex, row.action_index);
        if(Number(row.valid) === 1){
            week.valid = (BigInt(week.valid) + 1n).toString();
            week.validLastIndex = greater(week.validLastIndex, row.action_index);
            if(row.destination_id != null){
                const buyer = String(row.destination_id);
                const prior = buyers.get(buyer) || { bucket: buyer, valid: '0', lastIndex: '0' };
                prior.valid = (BigInt(prior.valid) + 1n).toString();
                prior.lastIndex = greater(prior.lastIndex, row.action_index);
                buyers.set(buyer, prior);
            }
        }
        weeks.set(bucket, week);
    }
    return { weeks: Array.from(weeks.values()), buyers: Array.from(buyers.values()) };
}

async function backfillBatch(db, cursor, limit){
    const size = Math.max(1, Math.floor(Number(limit) || 1));
    const rows = await db.doQueryStrict(
        "SELECT p.action_index, b.block_time, p.destination_id, " +
        "CASE WHEN s.status='valid' THEN 1 ELSE 0 END AS valid " +
        'FROM dispenses p INNER JOIN actions a ON (a.action_index=p.action_index) ' +
        'INNER JOIN blocks b ON (b.block_index=a.block_index) ' +
        'LEFT JOIN index_statuses s ON (s.id=p.status_id) ' +
        'WHERE p.action_index > ? ORDER BY p.action_index ASC LIMIT ?',
        [String(cursor || 0), size + 1]
    );
    const batch = rows.slice(0, size);
    if(batch.length === 0) return { keys: { weeks: [], buyers: [] }, nextCursor: String(cursor || 0), done: true };
    return {
        keys: backfillKeys(batch),
        nextCursor: String(batch[batch.length - 1].action_index),
        done: rows.length <= size
    };
}

function sum(rows, key){
    return rows.reduce((total, row) => total + BigInt(String(row[key] || 0)), 0n).toString();
}

function newest(rows, key){
    return rows.reduce((latest, row) => greater(latest, row[key]), '0');
}

async function apply(db, keys, ctx){
    const direction = ctx && ctx.direction < 0 ? -1 : 1;
    const block = ctx && ctx.asOfBlock != null ? ctx.asOfBlock : 0;
    const weeks = keys && Array.isArray(keys.weeks) ? keys.weeks : [];
    const buyers = keys && Array.isArray(keys.buyers) ? keys.buyers : [];

    await addCounts(db, 'dispense_week_tries', weeks.map(row => ({
        bucket: row.bucket, value: signed(row.tries, direction), lastIndex: row.lastIndex
    })), block);
    await addCounts(db, 'dispense_week_valid', weeks.map(row => ({
        bucket: row.bucket, value: signed(row.valid, direction), lastIndex: row.validLastIndex
    })), block);

    const tries = sum(weeks, 'tries');
    const valid = sum(weeks, 'valid');
    if(BigInt(tries) !== 0n || BigInt(valid) !== 0n) await addCounts(db, 'total', [
        { bucket: 'dispenses', value: signed(tries, direction), lastIndex: newest(weeks, 'lastIndex') },
        { bucket: 'dispenses_valid', value: signed(valid, direction), lastIndex: newest(weeks, 'validLastIndex') }
    ], block);

    const changed = await addCounts(db, 'dispense_buyer', buyers.map(row => ({
        bucket: row.bucket, value: signed(row.valid, direction), lastIndex: row.lastIndex
    })), block);
    const buyerDelta = changed.created - changed.removed;
    if(buyerDelta !== 0) await addCounts(db, 'total', [{
        bucket: 'dispense_buyers', value: String(buyerDelta), lastIndex: '0'
    }], block);
}

module.exports = {
    mode: 'delta',
    tables: ['blocks', 'actions', 'dispenses', 'index_statuses'],
    scopes: ['dispense_week_tries', 'dispense_week_valid', 'dispense_buyer', 'total'],
    collect,
    apply,
    backfillBatch
};
