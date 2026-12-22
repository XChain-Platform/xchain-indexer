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

const { addCounts, applyMembers } = require('../store.js');
const { deleteStatsAddresses } = require('../rows.js');

function marks(length){
    return new Array(length).fill('?').join(',');
}

function compareIds(left, right){
    const a = BigInt(left);
    const b = BigInt(right);
    return a < b ? -1 : (a > b ? 1 : 0);
}

function uniqueIds(values){
    return Array.from(new Set((values || []).filter(value => value != null).map(String))).sort(compareIds);
}

function keysOf(keys){
    return {
        sourceIds: uniqueIds(keys && keys.sourceIds),
        registrationActionIndexes: uniqueIds(keys && keys.registrationActionIndexes)
    };
}

async function collect(db, from, to){
    const sourceRows = await db.doQueryStrict(
        'SELECT DISTINCT a.source_id FROM actions a ' +
        'WHERE a.block_index BETWEEN ? AND ? AND a.source_id IS NOT NULL',
        [from, to]);
    const registrationRows = await db.doQueryStrict(
        'SELECT m.action_index FROM addresses m ' +
        'INNER JOIN actions a ON (a.action_index=m.action_index) ' +
        'INNER JOIN transactions t ON (t.tx_index=a.tx_index) ' +
        'INNER JOIN blocks b ON (b.block_index=t.block_index) ' +
        'WHERE a.block_index BETWEEN ? AND ?',
        [from, to]);
    return keysOf({
        sourceIds: sourceRows.map(row => row.source_id),
        registrationActionIndexes: registrationRows.map(row => row.action_index)
    });
}

async function addressExtrema(db, sourceIds){
    return db.doQueryStrict(
        'SELECT a.source_id, MIN(a.action_index) AS first_index, ' +
        'MAX(a.action_index) AS last_index FROM actions a ' +
        'WHERE a.source_id IN (' + marks(sourceIds.length) + ') GROUP BY a.source_id',
        sourceIds);
}

async function actionLocations(db, extrema){
    const indexes = uniqueIds(extrema.flatMap(row => [row.first_index, row.last_index]));
    if(indexes.length === 0) return new Map();
    const rows = await db.doQueryStrict(
        'SELECT a.action_index, a.block_index, b.block_time FROM actions a ' +
        'LEFT JOIN blocks b ON (b.block_index=a.block_index) ' +
        'WHERE a.action_index IN (' + marks(indexes.length) + ')',
        indexes);
    return new Map(rows.map(row => [String(row.action_index), row]));
}

function addressRows(extrema, locations, block){
    return extrema.map(row => {
        const first = locations.get(String(row.first_index));
        const last = locations.get(String(row.last_index));
        if(!first || !last) throw new Error('Missing action endpoint for address ' + row.source_id);
        return {
            sourceId: String(row.source_id),
            firstActionIndex: String(row.first_index),
            firstBlockIndex: String(first.block_index),
            lastActionIndex: String(row.last_index),
            lastBlockIndex: String(last.block_index),
            firstTime: first.block_time == null ? null : String(first.block_time),
            lastTime: last.block_time == null ? null : String(last.block_time),
            updatedBlock: String(block || 0)
        };
    });
}

async function existingAddresses(db, sourceIds){
    const rows = await db.doQueryStrict(
        'SELECT source_id FROM stats_address WHERE source_id IN (' + marks(sourceIds.length) + ')',
        sourceIds);
    return new Set(rows.map(row => String(row.source_id)));
}

async function insertAddresses(db, rows){
    if(rows.length === 0) return;
    const sql = 'INSERT INTO stats_address (source_id, first_action_index, first_block_index, ' +
        'last_action_index, last_block_index, first_time, last_time, updated_block) VALUES ' +
        rows.map(() => '(?,?,?,?,?,?,?,?)').join(',');
    const args = [];
    for(const row of rows) args.push(
        row.sourceId, row.firstActionIndex, row.firstBlockIndex,
        row.lastActionIndex, row.lastBlockIndex, row.firstTime, row.lastTime, row.updatedBlock);
    await db.doQueryStrict(sql, args);
}

function newestAction(rows){
    let newest = 0n;
    for(const row of rows){
        const value = BigInt(row.lastActionIndex);
        if(value > newest) newest = value;
    }
    return newest.toString();
}

async function applyAddresses(db, sourceIds, block){
    if(sourceIds.length === 0) return;
    const before = await existingAddresses(db, sourceIds);
    const extrema = await addressExtrema(db, sourceIds);
    const locations = await actionLocations(db, extrema);
    const rows = addressRows(extrema, locations, block);
    const after = new Set(rows.map(row => row.sourceId));
    let created = 0;
    let deleted = 0;
    for(const id of after) if(!before.has(id)) created += 1;
    for(const id of before) if(!after.has(id)) deleted += 1;
    await deleteStatsAddresses(db, sourceIds);
    await insertAddresses(db, rows);
    await addCounts(db, 'total', [{
        bucket: 'addresses_used', value: String(created - deleted), lastIndex: newestAction(rows)
    }], block);
}

async function registeredRows(db, actionIndexes){
    const rows = await db.doQueryStrict(
        'SELECT m.action_index FROM addresses m ' +
        'INNER JOIN actions a ON (a.action_index=m.action_index) ' +
        'INNER JOIN transactions t ON (t.tx_index=a.tx_index) ' +
        'INNER JOIN blocks b ON (b.block_index=t.block_index) ' +
        'WHERE m.action_index IN (' + marks(actionIndexes.length) + ')',
        actionIndexes);
    const present = new Set(rows.map(row => String(row.action_index)));
    return actionIndexes.map(actionIndex => present.has(actionIndex) ? {
        entityId: actionIndex,
        state: null,
        buckets: 'total:addresses_registered'
    } : { entityId: actionIndex, present: false });
}

async function applyRegistrations(db, actionIndexes, block){
    if(actionIndexes.length === 0) return;
    await applyMembers(db, 'address_reg', await registeredRows(db, actionIndexes), block);
}

async function apply(db, keys, ctx){
    const wanted = keysOf(keys);
    const block = ctx && ctx.asOfBlock != null ? ctx.asOfBlock : 0;
    await applyAddresses(db, wanted.sourceIds, block);
    await applyRegistrations(db, wanted.registrationActionIndexes, block);
}

function integerSquareRoot(value){
    if(value < 2n) return value;
    let current = value;
    let next = (current + 1n) / 2n;
    while(next < current){
        current = next;
        next = (current + value / current) / 2n;
    }
    return current;
}

function readCursor(cursor){
    try {
        const paired = BigInt(String(cursor || 0));
        if(paired < 0n) throw new RangeError('Negative address cursor');
        const diagonal = (integerSquareRoot(8n * paired + 1n) - 1n) / 2n;
        const registrationActionIndex = paired - diagonal * (diagonal + 1n) / 2n;
        return {
            sourceId: String(diagonal - registrationActionIndex),
            registrationActionIndex: String(registrationActionIndex)
        };
    } catch(error){
        return { sourceId: '0', registrationActionIndex: '0' };
    }
}

function writeCursor(state){
    const sourceId = BigInt(state.sourceId);
    const registrationActionIndex = BigInt(state.registrationActionIndex);
    const diagonal = sourceId + registrationActionIndex;
    return String(diagonal * (diagonal + 1n) / 2n + registrationActionIndex);
}

async function backfillBatch(db, cursor, limit){
    const state = readCursor(cursor);
    const size = Math.max(1, Math.floor(Number(limit) || 1));
    const sources = await db.doQueryStrict(
        'SELECT id FROM index_addresses WHERE id>? ORDER BY id ASC LIMIT ?',
        [state.sourceId, size]);
    const registrations = await db.doQueryStrict(
        'SELECT action_index FROM addresses WHERE action_index>? ORDER BY action_index ASC LIMIT ?',
        [state.registrationActionIndex, size]);
    if(sources.length > 0) state.sourceId = String(sources[sources.length - 1].id);
    if(registrations.length > 0)
        state.registrationActionIndex = String(registrations[registrations.length - 1].action_index);
    return {
        keys: keysOf({
            sourceIds: sources.map(row => row.id),
            registrationActionIndexes: registrations.map(row => row.action_index)
        }),
        nextCursor: writeCursor(state),
        done: sources.length < size && registrations.length < size
    };
}

module.exports = {
    mode: 'recompute',
    tables: ['actions', 'addresses', 'index_addresses', 'transactions', 'blocks'],
    scopes: ['address_reg', 'total'],
    statsTables: ['stats_address'],
    collect,
    apply,
    backfillBatch
};
