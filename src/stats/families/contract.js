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
 *********************************************************************
 *
 * XChain Indexer - contract statistics family
 *
 * Writer inventory, audited with git grep:
 * - contracts: createContract upserts and deleteContract deletes in
 *   src/db/contracts/index.js; purgeActionScopedTables deletes during rollback
 *   in src/db/rollback/rederive.js.
 * - contract_stakes: createContractStake upserts and
 *   setContractStakeDeactivationByPubkey stamps deactivation in
 *   src/db/contracts/stakes.js; slashContractStake changes amounts through
 *   src/db/contracts/slash.js; rotateContractStakeKey changes signing keys in
 *   src/db/database/controllers_vm.js; clearOrphanedDeactivations,
 *   restoreContractSlashAmounts and restoreDelegationRotations restore surviving
 *   rows through src/db/rollback/in_place_flips.js and
 *   src/db/rollback/stake_restores.js; purgeActionScopedTables deletes during
 *   rollback in src/db/rollback/rederive.js.
 *
 ********************************************************************/

'use strict';

const { addCounts, setCounts, applyMembers } = require('../store.js');

const MEMBER_SCOPE = 'contract';
const CONTRACT_SCOPES = [
    MEMBER_SCOPE,
    'total',
    'contract_status',
    'contract_deployer',
    'contract_feature',
    'contract_nooptin_time',
    'contract_code',
];

function marks(length){
    return new Array(length).fill('?').join(',');
}

function unique(values){
    return Array.from(new Set((values || []).map(String))).sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true }));
}

/**
 * Whether stored meta_json opts the contract in. The same predicate as the
 * indexer's declaresOwnerWithdraw: only the boolean true opts in, and an absent
 * key, false, "true", 1, a null meta_json or bytes that do not parse to a plain
 * object all read as not opted in.
 *
 * @param   {?string} metaJson  the contract's stored meta_json
 * @returns {boolean}
 */
function declaresOwnerWithdraw(metaJson){
    if(typeof metaJson !== 'string')
        return false;
    let parsed;
    try { parsed = JSON.parse(metaJson); } catch(e) { return false; }
    if(parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
        return false;
    return Object.prototype.hasOwnProperty.call(parsed, 'ownerWithdraw') && parsed.ownerWithdraw === true;
}

function normalizeKeys(keys){
    const source = keys || {};
    return {
        contractIndexes: unique(source.contractIndexes),
        codeHashes: unique(source.codeHashes),
        stakeIndexes: unique(source.stakeIndexes),
        stakeCount: source.stakeCount == null ? null : Number(source.stakeCount),
    };
}

function memberBuckets(row){
    const status = row.status == null ? 'unknown' : String(row.status);
    const buckets = [
        'total:contracts',
        'contract_status:' + status,
        'contract_deployer:' + String(row.source_id),
    ];
    if(status === 'valid') buckets.push('total:contracts_valid');
    if(row.cooldown_blocks != null) buckets.push('contract_feature:cooldown');
    if(declaresOwnerWithdraw(row.meta_json)){
        buckets.push('contract_feature:owner_withdraw_optin');
    } else {
        const blockTime = String(row.block_time).padStart(12, '0');
        buckets.push('contract_nooptin_time:' + blockTime);
    }
    return buckets.sort().join('\n');
}

async function collect(db, from, to, ctx){
    const contractRows = await db.doQueryStrict(
        `SELECT c.action_index, c.code_hash
         FROM contracts c
         INNER JOIN actions a ON (a.action_index=c.action_index)
         INNER JOIN transactions t ON (t.tx_index=a.tx_index)
         INNER JOIN blocks b ON (b.block_index=t.block_index)
         WHERE c.block_index BETWEEN ? AND ?
         ORDER BY c.action_index ASC`,
        [from, to]);

    let stakeRows = [];
    const cursor = ctx && ctx.cursor;
    const stakeCursor = cursor != null && String(cursor).startsWith('-')
        ? ((-BigInt(String(cursor))) - 1n).toString() : null;
    if(cursor == null || stakeCursor !== null){
        let cursorSql = '';
        const args = [from, to];
        if(stakeCursor !== null){
            cursorSql = ' AND cs.action_index <= ?';
            args.push(stakeCursor);
        }
        stakeRows = await db.doQueryStrict(
            `SELECT cs.action_index
             FROM contract_stakes cs
             INNER JOIN actions a ON (a.action_index=cs.action_index)
             INNER JOIN transactions t ON (t.tx_index=a.tx_index)
             INNER JOIN blocks b ON (b.block_index=t.block_index)
             WHERE b.block_index BETWEEN ? AND ?${cursorSql}
             ORDER BY cs.action_index ASC`,
            args);
    }

    return {
        contractIndexes: unique(contractRows.map(row => row.action_index)),
        codeHashes: unique(contractRows.map(row => row.code_hash)),
        stakeIndexes: unique(stakeRows.map(row => row.action_index)),
        stakeCount: stakeRows.length,
    };
}

async function contractRows(db, indexes){
    if(indexes.length === 0) return [];
    return db.doQueryStrict(
        `SELECT c.action_index, c.source_id, c.code_hash, c.cooldown_blocks,
                c.meta_json, s.status, deploy_block.block_time
         FROM contracts c
         INNER JOIN actions a ON (a.action_index=c.action_index)
         INNER JOIN transactions t ON (t.tx_index=a.tx_index)
         INNER JOIN blocks b ON (b.block_index=t.block_index)
         INNER JOIN blocks deploy_block ON (deploy_block.block_index=c.block_index)
         LEFT JOIN index_statuses s ON (s.id=c.status_id)
         WHERE c.action_index IN (${marks(indexes.length)})
         ORDER BY c.action_index ASC`,
        indexes);
}

async function applyContracts(db, keys, block){
    if(keys.contractIndexes.length === 0 && keys.codeHashes.length === 0) return;
    const rows = await contractRows(db, keys.contractIndexes);
    const byIndex = new Map(rows.map(row => [String(row.action_index), row]));
    const members = keys.contractIndexes.map(index => {
        const row = byIndex.get(String(index));
        if(!row) return { entityId: index, present: false };
        return {
            entityId: index,
            state: null,
            buckets: memberBuckets(row),
        };
    });
    const changed = await applyMembers(db, MEMBER_SCOPE, members, block);
    const deployers = changed.counts.contract_deployer;
    if(deployers && (deployers.created !== deployers.removed)){
        await addCounts(db, 'total', [{
            bucket: 'contract_deployers',
            value: String(deployers.created - deployers.removed),
            lastIndex: keys.contractIndexes[keys.contractIndexes.length - 1] || 0,
        }], block);
    }

    const touchedHashes = unique(keys.codeHashes.concat(rows.map(row => row.code_hash)));
    if(touchedHashes.length === 0) return;
    const grouped = await db.doQueryStrict(
        `SELECT code_hash, COUNT(*) AS deployments, MAX(action_index) AS last_index
         FROM contracts
         WHERE code_hash IN (${marks(touchedHashes.length)})
         GROUP BY code_hash
         ORDER BY code_hash ASC`,
        touchedHashes);
    const current = new Map(grouped.map(row => [String(row.code_hash), {
        bucket: String(row.code_hash),
        value: String(row.deployments),
        lastIndex: String(row.last_index),
    }]));
    const values = touchedHashes.map(hash => current.get(hash) || {
        bucket: hash, value: '0', lastIndex: '0'
    });
    const previous = await setCounts(db, 'contract_code', values, block);
    let codeHashDelta = 0;
    for(const hash of touchedHashes){
        const had = previous.has(hash);
        const has = current.has(hash);
        if(has && !had) codeHashDelta += 1;
        if(had && !has) codeHashDelta -= 1;
    }
    if(codeHashDelta !== 0){
        await addCounts(db, 'total', [{
            bucket: 'contract_code_hashes',
            value: String(codeHashDelta),
            lastIndex: grouped.reduce((latest, row) =>
                BigInt(row.last_index) > BigInt(latest) ? String(row.last_index) : latest, '0'),
        }], block);
    }
}

async function currentStakeCount(db, indexes){
    if(indexes.length === 0) return 0;
    const rows = await db.doQueryStrict(
        `SELECT COUNT(*) AS total
         FROM contract_stakes cs
         INNER JOIN actions a ON (a.action_index=cs.action_index)
         INNER JOIN transactions t ON (t.tx_index=a.tx_index)
         INNER JOIN blocks b ON (b.block_index=t.block_index)
         WHERE cs.action_index IN (${marks(indexes.length)})`,
        indexes);
    return rows.length === 0 ? 0 : Number(rows[0].total);
}

async function apply(db, sourceKeys, ctx){
    const keys = normalizeKeys(sourceKeys);
    const block = ctx && ctx.asOfBlock != null ? ctx.asOfBlock : 0;
    await applyContracts(db, keys, block);
    const count = keys.stakeCount == null
        ? await currentStakeCount(db, keys.stakeIndexes) : keys.stakeCount;
    if(count === 0) return;
    await addCounts(db, 'total', [{
        bucket: 'contract_stakes',
        value: String(count * ((ctx && ctx.direction) === -1 ? -1 : 1)),
        lastIndex: keys.stakeIndexes[keys.stakeIndexes.length - 1] || 0,
    }], block);
}

async function backfillBatch(db, cursor, limit){
    const text = String(cursor == null ? '0' : cursor);
    const batchLimit = Math.max(1, Math.floor(Number(limit) || 1));
    if(text.startsWith('-')){
        const after = ((-BigInt(text)) - 1n).toString();
        const rows = await db.doQueryStrict(
            `SELECT action_index FROM contract_stakes
             WHERE action_index > ? ORDER BY action_index ASC LIMIT ${batchLimit}`,
            [after]);
        const indexes = rows.map(row => String(row.action_index));
        const last = indexes.length ? indexes[indexes.length - 1] : after;
        return {
            keys: { contractIndexes: [], codeHashes: [], stakeIndexes: indexes, stakeCount: null },
            nextCursor: String(-(BigInt(last) + 1n)),
            done: rows.length < batchLimit,
        };
    }

    const after = BigInt(text) < 0n ? '0' : BigInt(text).toString();
    const rows = await db.doQueryStrict(
        `SELECT action_index FROM contracts
         WHERE action_index > ? ORDER BY action_index ASC LIMIT ${batchLimit}`,
        [after]);
    const indexes = rows.map(row => String(row.action_index));
    const last = indexes.length ? indexes[indexes.length - 1] : after;
    return {
        keys: { contractIndexes: indexes, codeHashes: [], stakeIndexes: [], stakeCount: 0 },
        nextCursor: rows.length < batchLimit ? '-1' : last,
        done: false,
    };
}

module.exports = {
    mode: 'delta',
    tables: ['contracts', 'contract_stakes'],
    scopes: CONTRACT_SCOPES,
    collect,
    apply,
    backfillBatch,
    declaresOwnerWithdraw,
};
