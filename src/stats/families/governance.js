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
 * Writer coverage found by git grep:
 * - db/polls/poll_create.js inserts and upserts definitions. The block_index
 *   collection leg covers both live writes and pre-purge rollback refreshes.
 * - db/polls/index.js finalizes polls. The resolved_block leg covers the flip.
 * - db/rollback/in_place_flips.js reopens polls. The resolved_block leg is
 *   collected before the reset. Its callback reset does not change counters.
 * - db/polls/index.js also writes deposit and callback fields. Those fields do
 *   not affect membership or state, so the existing block_index leg suffices.
 * - db/votes/index.js inserts append-only ballots and delegation set or clear
 *   rows. Their block_index legs cover live writes and pre-purge rollbacks.
 *
 *********************************************************************/

'use strict';

const { applyMembers, setCounts } = require('../store.js');

const CHUNK_SIZE = 1000;

function marks(length){
    return new Array(length).fill('?').join(',');
}

function numbers(values){
    return Array.from(new Set((values || []).map(value => Number(value))))
        .sort((left, right) => left - right);
}

function chunks(values){
    const result = [];
    for(let offset = 0; offset < values.length; offset += CHUNK_SIZE)
        result.push(values.slice(offset, offset + CHUNK_SIZE));
    return result;
}

async function collect(db, from, to){
    const pollRows = await db.doQueryStrict(
        'SELECT action_index FROM polls WHERE block_index BETWEEN ? AND ? ' +
        'UNION SELECT action_index FROM polls WHERE resolved_block BETWEEN ? AND ?',
        [from, to, from, to]);
    const ballotRows = await db.doQueryStrict(
        'SELECT DISTINCT action_index FROM votes WHERE block_index BETWEEN ? AND ?', [from, to]);
    const tickRows = await db.doQueryStrict(
        'SELECT DISTINCT tick_id FROM vote_delegations ' +
        'WHERE block_index BETWEEN ? AND ? AND tick_id IS NOT NULL', [from, to]);
    return {
        polls: numbers(pollRows.map(row => row.action_index)),
        ballots: numbers(ballotRows.map(row => row.action_index)),
        ticks: numbers(tickRows.map(row => row.tick_id))
    };
}

async function applyPolls(db, ids, block){
    for(const batch of chunks(numbers(ids))){
        const rows = await db.doQueryStrict(
            'SELECT m.action_index, m.poll_status, COALESCE(s1.status, \'valid\') AS status ' +
            'FROM polls m LEFT JOIN index_statuses s1 ON (s1.id=m.status_id) ' +
            'WHERE m.action_index IN (' + marks(batch.length) + ')', batch);
        const found = new Map(rows.map(row => [String(row.action_index), row]));
        await applyMembers(db, 'gov_poll', batch.map(actionIndex => {
            const row = found.get(String(actionIndex));
            if(!row) return { entity_id: actionIndex, buckets: null };
            const state = row.status === 'valid' ? String(row.poll_status) : 'refused';
            return { entity_id: actionIndex, state, buckets: 'gov:polls_' + state };
        }), block);
    }
}

async function applyBallots(db, ids, block){
    for(const batch of chunks(numbers(ids))){
        const rows = await db.doQueryStrict(
            'SELECT DISTINCT action_index FROM votes WHERE action_index IN (' + marks(batch.length) + ')', batch);
        const found = new Set(rows.map(row => String(row.action_index)));
        await applyMembers(db, 'gov_ballot', batch.map(actionIndex => ({
            entity_id: actionIndex,
            state: null,
            buckets: found.has(String(actionIndex)) ? 'gov:ballots' : null
        })), block);
    }
}

async function applyTicks(db, ids, block){
    for(const batch of chunks(numbers(ids))){
        const rows = await db.doQueryStrict(
            'SELECT vd.tick_id, COUNT(*) AS active FROM vote_delegations vd ' +
            'INNER JOIN (SELECT tick_id, delegator_address_id, MAX(action_index) AS max_ai ' +
            'FROM vote_delegations WHERE tick_id IN (' + marks(batch.length) + ') ' +
            'GROUP BY tick_id, delegator_address_id) l ' +
            'ON (l.tick_id=vd.tick_id AND l.delegator_address_id=vd.delegator_address_id ' +
            'AND l.max_ai=vd.action_index) WHERE vd.delegate_address_id IS NOT NULL ' +
            'GROUP BY vd.tick_id', batch);
        const active = new Map(rows.map(row => [String(row.tick_id), String(row.active)]));
        await setCounts(db, 'gov_delegations', batch.map(tickId => ({
            bucket: String(tickId),
            value: active.get(String(tickId)) || '0',
            lastIndex: tickId
        })), block);
    }
}

async function apply(db, collected, ctx){
    const keys = collected || {};
    const block = ctx && ctx.asOfBlock != null ? ctx.asOfBlock : 0;
    await applyPolls(db, keys.polls || [], block);
    await applyBallots(db, keys.ballots || [], block);
    await applyTicks(db, keys.ticks || [], block);
}

async function backfillBatch(db, cursor, limit){
    const after = Number(cursor || 0);
    const size = Number(limit);
    const polls = await db.doQueryStrict(
        'SELECT action_index FROM polls WHERE action_index > ? ' +
        'ORDER BY action_index ASC LIMIT ?', [after, size]);
    const ballots = await db.doQueryStrict(
        'SELECT DISTINCT action_index FROM votes WHERE action_index > ? ' +
        'ORDER BY action_index ASC LIMIT ?', [after, size]);
    const delegations = await db.doQueryStrict(
        'SELECT action_index, tick_id FROM vote_delegations WHERE action_index > ? ' +
        'ORDER BY action_index ASC, tick_id ASC LIMIT ?', [after, size]);
    const full = [polls, ballots, delegations].filter(rows => rows.length === size);
    const bound = full.length === 0 ? null : Math.min(...full.map(rows => Number(rows.at(-1).action_index)));
    const within = row => bound == null || Number(row.action_index) <= bound;
    return {
        keys: {
            polls: numbers(polls.filter(within).map(row => row.action_index)),
            ballots: numbers(ballots.filter(within).map(row => row.action_index)),
            ticks: numbers(delegations.filter(within).filter(row => row.tick_id != null).map(row => row.tick_id))
        },
        nextCursor: bound,
        done: bound == null
    };
}

function keysFromDump(table, rows){
    if(table === 'polls') return { polls: numbers(rows.map(row => row.action_index)) };
    if(table === 'votes') return { ballots: numbers(rows.map(row => row.action_index)) };
    if(table === 'vote_delegations')
        return { ticks: numbers(rows.filter(row => row.tick_id != null).map(row => row.tick_id)) };
    return null;
}

module.exports = {
    mode: 'recompute',
    tables: ['polls', 'votes', 'vote_delegations'],
    scopes: ['gov', 'gov_ballot', 'gov_delegations', 'gov_poll'],
    collect,
    apply,
    backfillBatch,
    keysFromDump
};
