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
 * Token statistics writer inventory, audited with git grep over src:
 *
 * balances: src/db/balances/index.js and src/actions/send/settle.js
 * insert, update, or delete current rows; src/db/rollback/sweeps.js
 * deletes rollback orphans. Ledger action rows cover every changed pair.
 *
 * tokens: src/db/tokens/token_writer.js inserts and updates token rows;
 * src/db/tokens/sanity_check.js updates supply; src/db/tokens/index.js,
 * src/db/database/ledger_checks.js, and src/db/rollback/rederive.js update
 * other fields. The rollback rederive path also performs the generic action
 * table delete. The token action leg covers row creation and deletion, and
 * the ledger leg covers every supply update. The one-off migration writer is
 * src/sql/migrations/2026-07-26-tokens-backfill-lock-mint-supply.sql.
 *
 * dispenses: src/db/dispenses/index.js inserts or updates rows, and the generic
 * action table delete is in src/db/rollback/rederive.js. Its action leg covers
 * every row and joins index_statuses for the explorer validity rule.
 *
 * Replica writers: xchain-sync src/client/applier.js uses insertRows and
 * upsertRows for tokens and dispenses; src/db/balance_helpers.js deletes and
 * inserts balances and updates tokens.supply. The same three collector legs
 * cover those replica writes on every live or catch-up range.
 *
 *********************************************************************/

'use strict';

const decimal = require('../decimal.js');
const { addCounts } = require('../store.js');

const mode = 'delta';
const tables = ['actions', 'balances', 'credits', 'debits', 'dispenses', 'index_statuses', 'tokens'];
const scopes = ['total'];
const statsTables = ['stats_token'];

function marks(length){
    return new Array(length).fill('?').join(',');
}

function unique(values){
    return Array.from(new Set((values || []).filter(value => value != null).map(String)))
        .sort((left, right) => {
            const a = BigInt(left);
            const b = BigInt(right);
            return a < b ? -1 : a > b ? 1 : 0;
        });
}

function pairKey(addressId, tickId){
    return String(addressId) + '\0' + String(tickId);
}

function countMap(rows, field){
    const result = new Map();
    for(const row of rows || []) result.set(String(row.tick_id), String(row[field]));
    return result;
}

function addDelta(target, tickId, value){
    const key = String(tickId);
    target.set(key, decimal.add(target.get(key) || '0', value));
}

function positive(value){
    return decimal.isPositive(value || '0');
}

function crossingDelta(current, net){
    const before = decimal.sub(current || '0', net || '0');
    return String(Number(positive(current)) - Number(positive(before)));
}

function gateTicks(ticks, cursor){
    const wanted = unique(ticks);
    if(cursor == null) return wanted;
    const high = BigInt(String(cursor));
    return wanted.filter(tick => BigInt(tick) <= high);
}

async function ledgerDeltas(db, from, to){
    const sql = `SELECT l.address_id, l.tick_id,
        SUM(CASE WHEN l.kind='credit' THEN CAST(l.amount AS DECIMAL(65,18))
                 ELSE -CAST(l.amount AS DECIMAL(65,18)) END) AS net
        FROM (
            SELECT c.address_id, c.tick_id, c.amount, 'credit' AS kind
            FROM credits c INNER JOIN actions a ON (a.action_index=c.action_index)
            WHERE a.block_index BETWEEN ? AND ?
            UNION ALL
            SELECT d.address_id, d.tick_id, d.amount, 'debit' AS kind
            FROM debits d INNER JOIN actions a ON (a.action_index=d.action_index)
            WHERE a.block_index BETWEEN ? AND ?
        ) l
        WHERE l.address_id IS NOT NULL AND l.tick_id IS NOT NULL
        GROUP BY l.address_id, l.tick_id
        ORDER BY l.address_id ASC, l.tick_id ASC`;
    return await db.doQueryStrict(sql, [from, to, from, to]);
}

async function currentBalances(db, ledger){
    if(ledger.length === 0) return new Map();
    const addresses = unique(ledger.map(row => row.address_id));
    const ticks = unique(ledger.map(row => row.tick_id));
    const sql = 'SELECT address_id, tick_id, amount FROM balances WHERE address_id IN (' +
        marks(addresses.length) + ') AND tick_id IN (' + marks(ticks.length) +
        ') ORDER BY address_id ASC, tick_id ASC';
    const rows = await db.doQueryStrict(sql, addresses.concat(ticks));
    const wanted = new Set(ledger.map(row => pairKey(row.address_id, row.tick_id)));
    return new Map(rows.filter(row => wanted.has(pairKey(row.address_id, row.tick_id)))
        .map(row => [pairKey(row.address_id, row.tick_id), String(row.amount)]));
}

async function dispenseDeltas(db, from, to){
    const sql = `SELECT d.give_tick_id AS tick_id, COUNT(*) AS dispenses
        FROM dispenses d
        INNER JOIN actions a ON (a.action_index=d.action_index)
        INNER JOIN index_statuses s ON (s.id=d.status_id)
        WHERE a.block_index BETWEEN ? AND ?
          AND d.give_tick_id IS NOT NULL AND s.status='valid'
        GROUP BY d.give_tick_id
        ORDER BY d.give_tick_id ASC`;
    return await db.doQueryStrict(sql, [from, to]);
}

async function createdTokenTicks(db, from, to){
    const sql = `SELECT t.tick_id
        FROM tokens t INNER JOIN actions a ON (a.action_index=t.action_index)
        WHERE a.block_index BETWEEN ? AND ? AND t.tick_id IS NOT NULL
        ORDER BY t.tick_id ASC`;
    return await db.doQueryStrict(sql, [from, to]);
}

async function collect(db, from, to, ctx){
    const ledger = await ledgerDeltas(db, from, to);
    const balances = await currentBalances(db, ledger);
    const dispenses = await dispenseDeltas(db, from, to);
    const created = await createdTokenTicks(db, from, to);
    const holders = new Map();
    for(const row of ledger){
        const current = balances.get(pairKey(row.address_id, row.tick_id)) || '0';
        addDelta(holders, row.tick_id, crossingDelta(current, row.net));
    }
    const validDispenses = countMap(dispenses, 'dispenses');
    const ticks = gateTicks([
        ...ledger.map(row => row.tick_id),
        ...dispenses.map(row => row.tick_id),
        ...created.map(row => row.tick_id)
    ], ctx && ctx.cursor);
    const allowed = new Set(ticks);
    return {
        ticks,
        holders: Object.fromEntries(Array.from(holders).filter(([tick]) => allowed.has(tick))),
        dispenses: Object.fromEntries(Array.from(validDispenses).filter(([tick]) => allowed.has(tick)))
    };
}

async function readTokenRows(db, ticks){
    const sql = 'SELECT tick_id, supply FROM tokens WHERE tick_id IN (' + marks(ticks.length) +
        ') ORDER BY tick_id ASC';
    return await db.doQueryStrict(sql, ticks);
}

async function readStatsRows(db, ticks){
    const sql = 'SELECT tick_id, holders, dispenses_valid FROM stats_token WHERE tick_id IN (' +
        marks(ticks.length) + ') ORDER BY tick_id ASC';
    return await db.doQueryStrict(sql, ticks);
}

function integerCount(value){
    const fixed = decimal.toFixed18(value);
    const parts = fixed.split('.');
    if(!/^0+$/.test(parts[1])) throw new TypeError('Token count is not an integer: ' + fixed);
    const result = BigInt(parts[0]);
    if(result < 0n) throw new RangeError('Token count became negative: ' + fixed);
    return result.toString();
}

function nextCount(before, delta, direction){
    const change = direction < 0 ? decimal.sub('0', delta || '0') : (delta || '0');
    return integerCount(decimal.add(before || '0', change));
}

async function replaceStatsRows(db, ticks, rows){
    await db.doQueryStrict('DELETE FROM stats_token WHERE tick_id IN (' + marks(ticks.length) + ')', ticks);
    if(rows.length === 0) return;
    const sql = 'INSERT INTO stats_token ' +
        '(tick_id, holders, dispenses_valid, supply_num, updated_block) VALUES ' +
        rows.map(() => '(?,?,?,?,?)').join(',');
    const args = [];
    for(const row of rows)
        args.push(row.tickId, row.holders, row.dispenses, row.supply, row.updatedBlock);
    await db.doQueryStrict(sql, args);
}

async function apply(db, collected, ctx){
    const ticks = unique(collected && collected.ticks);
    if(ticks.length === 0) return;
    const tokenRows = await readTokenRows(db, ticks);
    const statsRows = await readStatsRows(db, ticks);
    const tokens = new Map(tokenRows.map(row => [String(row.tick_id), row]));
    const prior = new Map(statsRows.map(row => [String(row.tick_id), row]));
    const holders = collected.holders || {};
    const dispenses = collected.dispenses || {};
    const direction = ctx && ctx.direction < 0 ? -1 : 1;
    const block = ctx && ctx.asOfBlock != null ? String(ctx.asOfBlock) : '0';
    const rows = [];
    let created = 0;
    let removed = 0;
    for(const tick of ticks){
        const token = tokens.get(tick);
        const old = prior.get(tick);
        if(!token){
            if(old) removed += 1;
            continue;
        }
        if(!old) created += 1;
        rows.push({
            tickId: tick,
            holders: nextCount(old && old.holders, holders[tick], direction),
            dispenses: nextCount(old && old.dispenses_valid, dispenses[tick], direction),
            supply: decimal.toFixed18(token.supply || '0'),
            updatedBlock: block
        });
    }
    await replaceStatsRows(db, ticks, rows);
    const tokenDelta = created - removed;
    if(tokenDelta !== 0) await addCounts(db, 'total', [{
        bucket: 'tokens', value: String(tokenDelta), lastIndex: block
    }], block);
}

async function groupedHolders(db, ticks){
    const sql = 'SELECT tick_id, COUNT(*) AS holders FROM balances WHERE tick_id IN (' +
        marks(ticks.length) + ') AND CAST(amount AS DECIMAL(65,18)) > 0 ' +
        'GROUP BY tick_id ORDER BY tick_id ASC';
    return await db.doQueryStrict(sql, ticks);
}

async function groupedDispenses(db, ticks){
    const sql = `SELECT d.give_tick_id AS tick_id, COUNT(*) AS dispenses
        FROM dispenses d INNER JOIN index_statuses s ON (s.id=d.status_id)
        WHERE d.give_tick_id IN (` + marks(ticks.length) + `) AND s.status='valid'
        GROUP BY d.give_tick_id ORDER BY d.give_tick_id ASC`;
    return await db.doQueryStrict(sql, ticks);
}

async function backfillBatch(db, cursor, limit){
    const rows = await db.doQueryStrict(
        'SELECT tick_id FROM tokens WHERE tick_id > ? ORDER BY tick_id ASC LIMIT ?',
        [cursor || 0, limit]);
    const ticks = unique(rows.map(row => row.tick_id));
    if(ticks.length === 0) return {
        keys: { ticks: [], holders: {}, dispenses: {} },
        nextCursor: String(cursor || 0), done: true
    };
    const holders = await groupedHolders(db, ticks);
    const dispenses = await groupedDispenses(db, ticks);
    return {
        keys: {
            ticks,
            holders: Object.fromEntries(countMap(holders, 'holders')),
            dispenses: Object.fromEntries(countMap(dispenses, 'dispenses'))
        },
        nextCursor: ticks[ticks.length - 1],
        done: rows.length < limit
    };
}

module.exports = {
    mode, tables, scopes, statsTables, collect, apply, backfillBatch
};
