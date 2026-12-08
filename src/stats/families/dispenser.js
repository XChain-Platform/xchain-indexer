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
 * Dispenser stats read-model family.
 *
 * Writer map, kept beside the collection contract:
 *
 * - src/db/dispensers/writes.js is the sole SQL upsert path for
 *   dispensers, dispenser_statuses, dispenser_edits, dispenser_cancels,
 *   dispenser_closes and dispenser_expires.
 * - src/db/dispenses/index.js is the sole SQL upsert path for dispenses.
 * - src/actions/dispenser/settle.js calls those writers for create, edit,
 *   cancel, open and cancelling rows.
 * - src/actions/dispense/settle.js writes every dispense and invokes the
 *   close action for empty and capped dispensers.
 * - src/actions/dispenser_close/settle.js writes closes and their terminal
 *   status rows; src/actions/dispenser_expire/settle.js does the same for
 *   expires; src/actions/sweep/settle.js writes sweep cancellations.
 * - src/db/rollback/rederive.js deletes all seven action-scoped tables by
 *   action_index. The rollback hook collects keys before that purge.
 *
 * Cancel, close and expire rows need no separate collection leg because
 * every successful state change also writes the dispenser_statuses row
 * collected here. A refused cancel changes no dispenser state. Edits are
 * collected explicitly so every state-bearing dispenser writer refreshes
 * its dispenser even when no counter changes.
 *
 *********************************************************************/

'use strict';

const decimal = require('../decimal.js');
const store = require('../store.js');
const { deleteStatsDispensers } = require('../rows.js');

const CHUNK_SIZE = 500;

function marks(length){
    return new Array(length).fill('?').join(',');
}

function chunks(values){
    const result = [];
    for(let offset = 0; offset < values.length; offset += CHUNK_SIZE)
        result.push(values.slice(offset, offset + CHUNK_SIZE));
    return result;
}

function uniqueIndexes(values){
    return Array.from(new Set((values || []).filter(value => value != null).map(String)))
        .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
}

function fixedAmount(value){
    return value == null || value === '' ? null : decimal.toFixed18(value);
}

function largerTime(left, right){
    if(left == null) return right == null ? null : String(right);
    if(right == null) return String(left);
    return BigInt(String(left)) >= BigInt(String(right)) ? String(left) : String(right);
}

async function readCollectedKeys(db, from, to){
    const sql = `SELECT d.action_index AS dispenser_action_index
                   FROM dispensers d INNER JOIN actions a ON a.action_index=d.action_index
                  WHERE a.block_index BETWEEN ? AND ?
                  UNION
                 SELECT p.dispenser_action_index
                   FROM dispenses p INNER JOIN actions a ON a.action_index=p.action_index
                  WHERE a.block_index BETWEEN ? AND ?
                  UNION
                 SELECT s.dispenser_action_index
                   FROM dispenser_statuses s INNER JOIN actions a ON a.action_index=s.action_index
                  WHERE a.block_index BETWEEN ? AND ?
                  UNION
                 SELECT e.dispenser_action_index
                   FROM dispenser_edits e INNER JOIN actions a ON a.action_index=e.action_index
                  WHERE a.block_index BETWEEN ? AND ?`;
    const args = [from, to, from, to, from, to, from, to];
    return uniqueIndexes((await db.doQueryStrict(sql, args)).map(row => row.dispenser_action_index));
}

async function readRangeDeltas(db, from, to){
    const sql = `SELECT p.dispenser_action_index, COUNT(*) AS tries,
                        SUM(CASE WHEN ps.status='valid' THEN 1 ELSE 0 END) AS valid,
                        b.block_time AS last_time
                   FROM dispenses p
                   INNER JOIN actions a ON a.action_index=p.action_index
                   LEFT JOIN index_statuses ps ON ps.id=p.status_id
                   INNER JOIN (
                       SELECT p2.dispenser_action_index, MAX(p2.action_index) AS action_index
                         FROM dispenses p2 INNER JOIN actions a2 ON a2.action_index=p2.action_index
                        WHERE a2.block_index BETWEEN ? AND ?
                        GROUP BY p2.dispenser_action_index
                   ) latest ON latest.dispenser_action_index=p.dispenser_action_index
                   INNER JOIN actions la ON la.action_index=latest.action_index
                   LEFT JOIN blocks b ON b.block_index=la.block_index
                  WHERE a.block_index BETWEEN ? AND ?
                  GROUP BY p.dispenser_action_index, b.block_time
                  ORDER BY p.dispenser_action_index ASC`;
    return db.doQueryStrict(sql, [from, to, from, to]);
}

function deltaMap(rows, allowed){
    const result = new Map();
    for(const row of rows){
        const key = String(row.dispenser_action_index);
        if(allowed && !allowed.has(key)) continue;
        result.set(key, {
            tries: String(row.tries || 0),
            valid: String(row.valid || 0),
            last_time: row.last_time == null ? null : String(row.last_time)
        });
    }
    return result;
}

async function collect(db, from, to, ctx){
    let keys = await readCollectedKeys(db, from, to);
    const rows = await readRangeDeltas(db, from, to);
    if(ctx.cursor != null){
        const cursor = BigInt(String(ctx.cursor));
        keys = keys.filter(key => BigInt(key) <= cursor);
    }
    const allowed = new Set(keys);
    return { keys, dispenses: Object.fromEntries(deltaMap(rows, allowed)) };
}

async function readOldRows(db, keys){
    const found = new Map();
    for(const part of chunks(keys)){
        const sql = `SELECT dispenser_action_index, status, tries, valid, last_time,
                            stock_num, lot_num, updated_block
                       FROM stats_dispenser
                      WHERE dispenser_action_index IN (${marks(part.length)})
                      ORDER BY dispenser_action_index ASC`;
        for(const row of await db.doQueryStrict(sql, part)) found.set(String(row.dispenser_action_index), row);
    }
    return found;
}

async function readSourceRows(db, keys){
    const found = new Map();
    for(const part of chunks(keys)){
        const list = marks(part.length);
        const sql = `SELECT d.action_index AS dispenser_action_index,
                            cs.status AS create_status, ls.status AS latest_status,
                            d.give_ownership, d.give_escrow, d.get_amount,
                            d.fiat_id, d.get_tick_id, c.coin AS get_coin
                       FROM dispensers d
                       LEFT JOIN index_statuses cs ON cs.id=d.status_id
                       LEFT JOIN (
                           SELECT dispenser_action_index, MAX(action_index) AS action_index
                             FROM dispenser_statuses
                            WHERE dispenser_action_index IN (${list})
                            GROUP BY dispenser_action_index
                       ) latest ON latest.dispenser_action_index=d.action_index
                       LEFT JOIN dispenser_statuses s
                              ON s.dispenser_action_index=latest.dispenser_action_index
                             AND s.action_index=latest.action_index
                       LEFT JOIN index_statuses ls ON ls.id=s.status_id
                       LEFT JOIN index_coins c ON c.id=d.get_coin_id
                      WHERE d.action_index IN (${list})
                      ORDER BY d.action_index ASC`;
        for(const row of await db.doQueryStrict(sql, part.concat(part)))
            found.set(String(row.dispenser_action_index), row);
    }
    return found;
}

async function readSurvivorTimes(db, keys){
    const found = new Map();
    const sql = `SELECT latest.dispenser_action_index, b.block_time AS last_time
                   FROM (
                       SELECT p.dispenser_action_index, MAX(p.action_index) AS action_index
                         FROM dispenses p
                        WHERE p.dispenser_action_index IN (${marks(keys.length)})
                        GROUP BY p.dispenser_action_index
                   ) latest
                   INNER JOIN actions a ON a.action_index=latest.action_index
                   LEFT JOIN blocks b ON b.block_index=a.block_index
                  ORDER BY latest.dispenser_action_index ASC`;
    for(const row of await db.doQueryStrict(sql, keys))
        found.set(String(row.dispenser_action_index), row.last_time == null ? null : String(row.last_time));
    return found;
}

function statusFor(row){
    if(String(row.create_status || '').toLowerCase() !== 'valid') return 'invalid';
    return row.latest_status == null ? 'unknown' : String(row.latest_status);
}

function amountsFor(row, ctx){
    const valid = String(row.create_status || '').toLowerCase() === 'valid';
    const ownership = Number(row.give_ownership || 0) === 1;
    const stock = valid && !ownership ? fixedAmount(row.give_escrow) : null;
    const nativeLot = valid && !ownership && row.fiat_id == null && row.get_tick_id == null &&
        row.get_coin != null && String(row.get_coin).toLowerCase() === String(ctx.coin || '').toLowerCase();
    const amount = nativeLot ? fixedAmount(row.get_amount) : null;
    return { stock, lot: amount != null && decimal.isPositive(amount) ? amount : null };
}

function nextRow(key, source, old, delta, direction, survivor, ctx){
    if(!source) return null;
    const priorTries = BigInt(String(old ? old.tries : 0));
    const priorValid = BigInt(String(old ? old.valid : 0));
    const changeTries = BigInt(delta ? delta.tries : 0) * BigInt(direction);
    const changeValid = BigInt(delta ? delta.valid : 0) * BigInt(direction);
    let lastTime = old && old.last_time != null ? String(old.last_time) : null;
    if(direction > 0) lastTime = largerTime(lastTime, delta && delta.last_time);
    else if(delta && delta.last_time != null && lastTime === String(delta.last_time))
        lastTime = survivor == null ? null : String(survivor);
    const amounts = amountsFor(source, ctx);
    return {
        dispenser_action_index: key,
        status: statusFor(source),
        tries: Number(priorTries + changeTries),
        valid: Number(priorValid + changeValid),
        last_time: lastTime,
        stock_num: amounts.stock,
        lot_num: amounts.lot,
        updated_block: ctx.asOfBlock || 0
    };
}

function countDeltas(oldRows, nextRows, keys){
    const status = [];
    const total = [];
    for(const key of keys){
        const before = oldRows.get(key);
        const after = nextRows.get(key);
        if(before) status.push({ bucket: String(before.status), value: '-1', lastIndex: key });
        if(after) status.push({ bucket: after.status, value: '1', lastIndex: key });
        if(before) total.push({ bucket: 'dispensers', value: '-1', lastIndex: key });
        if(after) total.push({ bucket: 'dispensers', value: '1', lastIndex: key });
        if(before && String(before.status) !== 'invalid')
            total.push({ bucket: 'dispensers_valid', value: '-1', lastIndex: key });
        if(after && after.status !== 'invalid')
            total.push({ bucket: 'dispensers_valid', value: '1', lastIndex: key });
    }
    return { status, total };
}

async function writeRows(db, keys, rows){
    await deleteStatsDispensers(db, keys);
    const present = keys.map(key => rows.get(key)).filter(Boolean);
    for(const part of chunks(present)){
        const sql = `INSERT INTO stats_dispenser
                     (dispenser_action_index, status, tries, valid, last_time,
                      stock_num, lot_num, updated_block) VALUES ` +
                    part.map(() => '(?,?,?,?,?,?,?,?)').join(',');
        const args = [];
        for(const row of part) args.push(row.dispenser_action_index, row.status, row.tries, row.valid,
            row.last_time, row.stock_num, row.lot_num, row.updated_block);
        await db.doQueryStrict(sql, args);
    }
}

async function apply(db, collected, ctx){
    const keys = uniqueIndexes(collected && collected.keys);
    if(keys.length === 0) return;
    const oldRows = await readOldRows(db, keys);
    const sourceRows = await readSourceRows(db, keys);
    const deltas = new Map(Object.entries((collected && collected.dispenses) || {}));
    const direction = Number(ctx.direction || 1);
    const rollbackKeys = direction < 0 ? keys.filter(key => {
        const old = oldRows.get(key);
        const delta = deltas.get(key);
        return old && delta && delta.last_time != null && String(old.last_time) === String(delta.last_time);
    }) : [];
    const survivorTimes = rollbackKeys.length ? await readSurvivorTimes(db, rollbackKeys) : new Map();
    const nextRows = new Map();
    for(const key of keys){
        const row = nextRow(key, sourceRows.get(key), oldRows.get(key), deltas.get(key), direction,
            survivorTimes.get(key), ctx);
        if(row) nextRows.set(key, row);
    }
    const changes = countDeltas(oldRows, nextRows, keys);
    await writeRows(db, keys, nextRows);
    if(changes.status.length) await store.addCounts(db, 'dispenser_status', changes.status, ctx.asOfBlock || 0);
    if(changes.total.length) await store.addCounts(db, 'total', changes.total, ctx.asOfBlock || 0);
}

async function readBackfillDeltas(db, keys){
    const result = new Map();
    const list = marks(keys.length);
    const sql = `SELECT p.dispenser_action_index, COUNT(*) AS tries,
                        SUM(CASE WHEN ps.status='valid' THEN 1 ELSE 0 END) AS valid,
                        b.block_time AS last_time
                   FROM dispenses p
                   LEFT JOIN index_statuses ps ON ps.id=p.status_id
                   INNER JOIN (
                       SELECT dispenser_action_index, MAX(action_index) AS action_index
                         FROM dispenses
                        WHERE dispenser_action_index IN (${list})
                        GROUP BY dispenser_action_index
                   ) latest ON latest.dispenser_action_index=p.dispenser_action_index
                   INNER JOIN actions a ON a.action_index=latest.action_index
                   LEFT JOIN blocks b ON b.block_index=a.block_index
                  WHERE p.dispenser_action_index IN (${list})
                  GROUP BY p.dispenser_action_index, b.block_time
                  ORDER BY p.dispenser_action_index ASC`;
    for(const [key, value] of deltaMap(await db.doQueryStrict(sql, keys.concat(keys)))) result.set(key, value);
    return result;
}

async function backfillBatch(db, cursor, limit){
    const rows = await db.doQueryStrict(
        'SELECT action_index FROM dispensers WHERE action_index > ? ORDER BY action_index ASC LIMIT ?',
        [cursor || 0, limit]);
    const keys = uniqueIndexes(rows.map(row => row.action_index));
    if(keys.length === 0) return { done: true, nextCursor: cursor || 0 };
    const deltas = await readBackfillDeltas(db, keys);
    return {
        keys: { keys, dispenses: Object.fromEntries(deltas) },
        nextCursor: keys[keys.length - 1],
        done: keys.length < Number(limit)
    };
}

module.exports = {
    mode: 'delta',
    tables: ['dispensers', 'dispenses', 'dispenser_statuses', 'dispenser_edits'],
    scopes: ['dispenser_status', 'total'],
    statsTables: ['stats_dispenser'],
    collect,
    apply,
    backfillBatch
};
