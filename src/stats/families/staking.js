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
 * Staking read-model writers and their collection bounds:
 *
 * - createStake inserts or replaces stakes rows under an action_index. The
 *   action range catches it. setStakeDeactivationByPubkey and
 *   setStakeDeactivationBySourceAndPubkey stamp deactivation_block, caught by
 *   that indexed range. activation_block catches pending rows becoming active.
 * - slashCapabilityStake burns stakes and unstakes amounts in place. Its
 *   capability_slash_debits rows name each target and block.
 * - createUnstake, including rollcall_close eviction unstakes with allocated
 *   action indexes, is caught by the action range. markCooldownsCompleted and
 *   reverseMaturedRefunds flip status in place at cooldown_end_block, caught by
 *   that indexed range.
 * - incrementAttestationValidatorStat and rollback attestation recomputation
 *   upsert attest_validator_stats and set last_updated_block, caught by its
 *   indexed range. Rollback deletion is covered because collection precedes
 *   the purge.
 * - rollback clearOrphanedDeactivations is covered by the orphaned unstake keys
 *   collected before deletion.
 *
 *********************************************************************/

'use strict';

const { addCounts, applyMembers } = require('../store.js');

const UINT64_SPAN = 18446744073709551616n;
const UNSTAKE_CURSOR = UINT64_SPAN;
const ATTEST_CURSOR = UINT64_SPAN * 2n;

function marks(length){
    return new Array(length).fill('?').join(',');
}

function strings(values){
    return Array.from(new Set((values || []).filter(value => value !== null && value !== undefined)
        .map(String))).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function emptyKeys(){
    return { stakeKeys: [], stakeActions: [], unstakes: [], attest: [], attestPairs: [] };
}

function mergeInto(target, source){
    for(const field of ['stakeKeys', 'stakeActions', 'unstakes', 'attest', 'attestPairs'])
        target[field] = strings((target[field] || []).concat((source && source[field]) || []));
    return target;
}

function rowValue(row, camel, snake){
    return row[camel] === undefined ? row[snake] : row[camel];
}

function month(blockTime){
    const date = new Date(Number(blockTime || 0) * 1000);
    return String(date.getUTCFullYear()).padStart(4, '0') + '-' +
        String(date.getUTCMonth() + 1).padStart(2, '0');
}

function quality(value){
    const number = Number(value || 0);
    return (Number.isFinite(number) ? number : 0).toFixed(4).padStart(12, '0');
}

function stakeMember(row, tip){
    const status = String(row.status || '');
    const valid = status === 'valid';
    let state = 'invalid';
    if(valid){
        if(BigInt(String(row.activation_block)) > tip) state = 'pending';
        else if(row.deactivation_block !== null && row.deactivation_block !== undefined &&
            BigInt(String(row.deactivation_block)) <= tip) state = 'deactivated';
        else state = 'active';
    }
    const buckets = [
        'stake_rows:all',
        'stake_rows:' + state,
        'stake_amount:' + state + '=' + String(row.amount || 0),
        'stake_version:' + String(row.version),
        'stake_month:' + month(row.block_time)
    ];
    if(!valid) buckets.push('stake_status:' + status);
    if(valid){
        buckets.push('stake_key_valid:' + String(row.signing_pubkey_id));
        buckets.push('stake_source_valid:' + String(row.source_id));
        if(state === 'active') buckets.push('stake_key_active:' + String(row.signing_pubkey_id));
    }
    return { entity_id: row.action_index, state, buckets: buckets.join('\n') };
}

function unstakeMember(row){
    const status = String(row.status || '');
    let state = 'other';
    if(status === 'completed') state = 'completed';
    else if(status === 'valid' || status === 'pending') state = 'cooling';
    else if(status.startsWith('invalid')) state = 'invalid';
    return {
        entity_id: row.action_index,
        state,
        buckets: [
            'unstake_rows:' + state,
            'unstake_amount:' + state + '=' + String(row.amount || 0),
            'unstake_month:' + month(row.block_time)
        ].join('\n')
    };
}

function attestMember(row){
    return {
        entity_id: row.id,
        state: null,
        buckets: [
            'attest:fulfilled=' + String(rowValue(row, 'fulfilledCount', 'fulfilled_count') || 0),
            'attest:missed=' + String(rowValue(row, 'missedCount', 'missed_count') || 0),
            'attest:slashed=' + String(rowValue(row, 'slashedCount', 'slashed_count') || 0),
            'attest_validator:' + String(rowValue(row, 'validatorPubkey', 'validator_pubkey')),
            'attest_quality:' + quality(rowValue(row, 'qualityScore', 'quality_score'))
        ].join('\n')
    };
}

function distinctDeltas(result, mappings){
    const deltas = [];
    for(const [scope, bucket] of mappings){
        const report = result.counts[scope];
        if(!report) continue;
        const value = report.created - report.removed;
        if(value !== 0) deltas.push({ bucket, value: String(value), lastIndex: 0 });
    }
    return deltas;
}

async function applyStakeMembers(db, keys, block, tip){
    const signingKeys = strings(keys.stakeKeys);
    const requested = new Map(strings(keys.stakeActions).map(id => [id, null]));
    if(signingKeys.length > 0){
        const rows = await db.doQueryStrict(
            `SELECT s.action_index, s.source_id, s.version, s.signing_pubkey_id,
                    s.amount, s.activation_block, s.deactivation_block,
                    COALESCE(i.status, '') AS status, b.block_time
               FROM stakes s
               LEFT JOIN index_statuses i ON i.id = s.status_id
               LEFT JOIN blocks b ON b.block_index = s.block_index
              WHERE s.signing_pubkey_id IN (${marks(signingKeys.length)})
              ORDER BY s.action_index ASC`, signingKeys);
        for(const row of rows) requested.set(String(row.action_index), stakeMember(row, tip));
    }
    if(requested.size === 0) return;
    const result = await applyMembers(db, 'stake', requested, block);
    const deltas = distinctDeltas(result, [
        ['stake_key_valid', 'stake_signing_keys'],
        ['stake_key_active', 'stake_active_signing_keys'],
        ['stake_source_valid', 'stakers']
    ]);
    if(deltas.length > 0) await addCounts(db, 'total', deltas, block);
}

async function applyUnstakeMembers(db, ids, block){
    const wanted = strings(ids);
    if(wanted.length === 0) return;
    const requested = new Map(wanted.map(id => [id, null]));
    const rows = await db.doQueryStrict(
        `SELECT u.action_index, u.amount, COALESCE(i.status, '') AS status, b.block_time
           FROM unstakes u
           LEFT JOIN index_statuses i ON i.id = u.status_id
           LEFT JOIN blocks b ON b.block_index = u.block_index
          WHERE u.action_index IN (${marks(wanted.length)})
          ORDER BY u.action_index ASC`, wanted);
    for(const row of rows) requested.set(String(row.action_index), unstakeMember(row));
    await applyMembers(db, 'unstake', requested, block);
}

function dumpedNaturalKeys(rows){
    const found = new Map();
    for(const row of (rows || [])){
        const pubkey = String(rowValue(row, 'validatorPubkey', 'validator_pubkey') || '');
        const provider = String(rowValue(row, 'providerId', 'provider_id') || '');
        if(pubkey && provider) found.set(pubkey + '\n' + provider, [pubkey, provider]);
    }
    return Array.from(found.values());
}

function encodedNaturalKeys(rows){
    return dumpedNaturalKeys(rows).map(pair => JSON.stringify(pair));
}

async function resolveAttestPairs(db, encoded){
    const pairs = strings(encoded).map(value => JSON.parse(value));
    if(pairs.length === 0) return [];
    const predicates = pairs.map(() => '(validator_pubkey=? AND provider_id=?)').join(' OR ');
    const rows = await db.doQueryStrict(
        `SELECT id FROM attest_validator_stats WHERE ${predicates} ORDER BY id ASC`, pairs.flat());
    return rows.map(row => String(row.id));
}

async function attestKeysFromDump(db, dumpRows){
    const dumped = new Map();
    for(const row of dumpRows){
        const pair = dumpedNaturalKeys([row])[0];
        if(pair) dumped.set(JSON.stringify(pair), row);
    }
    const pairs = strings(Array.from(dumped.keys())).map(value => JSON.parse(value));
    const predicates = pairs.map(() => '(validator_pubkey=? AND provider_id=?)').join(' OR ');
    const rows = pairs.length === 0 ? [] : await db.doQueryStrict(
        `SELECT id, validator_pubkey, provider_id
           FROM attest_validator_stats
          WHERE ${predicates}
          ORDER BY id ASC`, pairs.flat());
    const members = await db.doQueryStrict(
        'SELECT entity_id, state, buckets FROM stats_members WHERE scope=? ORDER BY entity_id ASC', ['attest']);
    const prior = new Map(members.map(row => [String(row.entity_id), row]));
    const current = new Set();
    const changed = [];
    for(const row of rows){
        const id = String(row.id);
        const values = dumped.get(JSON.stringify([String(row.validator_pubkey), String(row.provider_id)]));
        const next = attestMember(Object.assign({}, values, { id: row.id }));
        const old = prior.get(id);
        current.add(id);
        if(!old || (old.state == null ? null : String(old.state)) !== next.state ||
            String(old.buckets) !== next.buckets) changed.push(row.id);
    }
    for(const row of members) if(!current.has(String(row.entity_id))) changed.push(row.entity_id);
    return changed.sort((left, right) => {
        const a = BigInt(String(left));
        const b = BigInt(String(right));
        return a < b ? -1 : a > b ? 1 : 0;
    });
}

async function applyAttestMembers(db, keys, block){
    const wanted = strings(keys.attest.concat(await resolveAttestPairs(db, keys.attestPairs)));
    if(wanted.length === 0) return;
    const requested = new Map(wanted.map(id => [id, null]));
    const rows = await db.doQueryStrict(
        `SELECT id, validator_pubkey, fulfilled_count, missed_count, slashed_count, quality_score
           FROM attest_validator_stats
          WHERE id IN (${marks(wanted.length)})
          ORDER BY id ASC`, wanted);
    for(const row of rows) requested.set(String(row.id), attestMember(row));
    const result = await applyMembers(db, 'attest', requested, block);
    const deltas = distinctDeltas(result, [['attest_validator', 'attest_validators']]);
    if(deltas.length > 0) await addCounts(db, 'total', deltas, block);
}

async function collect(db, from, to){
    const keys = emptyKeys();
    const range = [from, to];
    const stakeRows = await db.doQueryStrict(
        `SELECT action_index, signing_pubkey_id FROM stakes
          WHERE action_index IN (SELECT action_index FROM actions WHERE block_index BETWEEN ? AND ?)
         UNION
         SELECT action_index, signing_pubkey_id FROM stakes WHERE activation_block BETWEEN ? AND ?
         UNION
         SELECT action_index, signing_pubkey_id FROM stakes WHERE deactivation_block BETWEEN ? AND ?`,
        range.concat(range, range));
    for(const row of stakeRows){
        keys.stakeActions.push(row.action_index);
        keys.stakeKeys.push(row.signing_pubkey_id);
    }

    const unstakeRows = await db.doQueryStrict(
        `SELECT action_index, signing_pubkey_id FROM unstakes
          WHERE action_index IN (SELECT action_index FROM actions WHERE block_index BETWEEN ? AND ?)
         UNION
         SELECT action_index, signing_pubkey_id FROM unstakes WHERE cooldown_end_block BETWEEN ? AND ?`,
        range.concat(range));
    for(const row of unstakeRows){
        keys.unstakes.push(row.action_index);
        keys.stakeKeys.push(row.signing_pubkey_id);
    }

    const slashRows = await db.doQueryStrict(
        `SELECT d.target_table, d.stake_action_index,
                s.signing_pubkey_id AS stake_signing_pubkey_id,
                u.signing_pubkey_id AS unstake_signing_pubkey_id
           FROM capability_slash_debits d
           LEFT JOIN stakes s ON d.target_table='stakes' AND s.action_index=d.stake_action_index
           LEFT JOIN unstakes u ON d.target_table='unstakes' AND u.action_index=d.stake_action_index
          WHERE d.block_index BETWEEN ? AND ?
          ORDER BY d.id ASC`, range);
    for(const row of slashRows){
        if(row.target_table === 'stakes'){
            keys.stakeActions.push(row.stake_action_index);
            keys.stakeKeys.push(row.stake_signing_pubkey_id);
        } else {
            keys.unstakes.push(row.stake_action_index);
            keys.stakeKeys.push(row.unstake_signing_pubkey_id);
        }
    }

    const attestRows = await db.doQueryStrict(
        `SELECT id, validator_pubkey, provider_id FROM attest_validator_stats
          WHERE last_updated_block BETWEEN ? AND ? ORDER BY id ASC`, range);
    keys.attest.push(...attestRows.map(row => row.id));
    keys.attestPairs.push(...encodedNaturalKeys(attestRows));
    return mergeInto(emptyKeys(), keys);
}

async function apply(db, keys, ctx){
    const requested = mergeInto(emptyKeys(), Array.isArray(keys) ? { attest: keys } : (keys || {}));
    const block = String(ctx.asOfBlock || 0);
    const tip = BigInt(block);
    await applyStakeMembers(db, requested, block, tip);
    await applyUnstakeMembers(db, requested.unstakes, block);
    await applyAttestMembers(db, requested, block);
}

function decodeCursor(cursor){
    const value = BigInt(String(cursor || 0).replace(/\.0+$/, ''));
    if(value >= ATTEST_CURSOR) return { phase: 'attest', value: value - ATTEST_CURSOR };
    if(value >= UNSTAKE_CURSOR) return { phase: 'unstake', value: value - UNSTAKE_CURSOR };
    return { phase: 'stake', value };
}

async function page(db, table, column, cursor, limit){
    return db.doQueryStrict(
        `SELECT ${column} FROM ${table} WHERE ${column} > ? ORDER BY ${column} ASC LIMIT ?`,
        [String(cursor), limit]);
}

async function backfillBatch(db, cursor, limit){
    const position = decodeCursor(cursor);
    if(position.phase === 'stake'){
        const rows = await db.doQueryStrict(
            `SELECT action_index, signing_pubkey_id FROM stakes
              WHERE action_index > ? ORDER BY action_index ASC LIMIT ?`,
            [String(position.value), limit]);
        if(rows.length > 0) return {
            keys: mergeInto(emptyKeys(), {
                stakeKeys: rows.map(row => row.signing_pubkey_id),
                stakeActions: rows.map(row => row.action_index)
            }),
            nextCursor: String(BigInt(String(rows[rows.length - 1].action_index))),
            done: false
        };
        return { keys: emptyKeys(), nextCursor: String(UNSTAKE_CURSOR), done: false };
    }
    if(position.phase === 'unstake'){
        const rows = await page(db, 'unstakes', 'action_index', position.value, limit);
        if(rows.length > 0) return {
            keys: mergeInto(emptyKeys(), { unstakes: rows.map(row => row.action_index) }),
            nextCursor: String(UNSTAKE_CURSOR + BigInt(String(rows[rows.length - 1].action_index))),
            done: false
        };
        return { keys: emptyKeys(), nextCursor: String(ATTEST_CURSOR), done: false };
    }
    const rows = await page(db, 'attest_validator_stats', 'id', position.value, limit);
    if(rows.length > 0) return {
        keys: mergeInto(emptyKeys(), { attest: rows.map(row => row.id) }),
        nextCursor: String(ATTEST_CURSOR + BigInt(String(rows[rows.length - 1].id))),
        done: false
    };
    return { keys: emptyKeys(), nextCursor: String(ATTEST_CURSOR + position.value), done: true };
}

async function keysFromDump(table, rows, ctx){
    if(table !== 'attest_validator_stats') return null;
    const db = ctx && ctx.db;
    if(!db) throw new TypeError('staking keysFromDump requires ctx.db');
    return attestKeysFromDump(db, Array.isArray(rows) ? rows : []);
}

module.exports = {
    mode: 'recompute',
    tables: ['stakes', 'unstakes', 'attest_validator_stats', 'capability_slash_debits'],
    scopes: [
        'stake', 'unstake', 'attest', 'stake_rows', 'stake_amount', 'stake_status',
        'stake_version', 'stake_month', 'stake_key_valid', 'stake_key_active',
        'stake_source_valid', 'unstake_rows', 'unstake_amount', 'unstake_month',
        'attest_validator', 'attest_quality', 'total'
    ],
    collect,
    apply,
    backfillBatch,
    keysFromDump
};
