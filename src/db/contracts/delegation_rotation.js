/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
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
 * XChain Indexer - Database mixin part: contracts / delegation_rotation
 *
 * DELEGATE v1 signing-key rotations: materializing them onto contract_stakes and
 * contract_unstakes, reverting revoked ones, and their reorg-restore journal.
 * Merged into the contracts mixin by db/contracts/index.js, which db/index.js installs
 * onto Database.prototype, so call sites stay this.db.<method>().
 *
 ********************************************************************/

const gateRegistry = require('../../consensus/gate_registry.js');
const STAKE_OWNERSHIP_CONSISTENCY =
    'stake_ownership_consistency_activation.STAKE_OWNERSHIP_CONSISTENCY_ACTIVATION';

module.exports = {

    // Materialize matured DELEGATE v1 signing-key rotations onto contract_stakes,
    // gated by CONTRACT_DELEGATION_MATERIALIZE; the caller also supplies the
    // DELEGATION_ROTATE_IN_WINDOW decision).
    //
    // WHY THIS EXISTS. DELEGATE v1 wrote contract_delegations and stopped there, but all THREE
    // contract-stake lookup surfaces key on contract_stakes.signing_pubkey_id:
    // getContractStakeDataForVM (what a contract sees through getStake/getStakers/
    // getTotalStaked), getActiveContractStakeByPubkey (the UNSTAKE refund aggregate) and
    // slashContractStake (the SLASH deduction). So a rotated key owned nothing: it never
    // appeared in getStakers, and a SLASH against it deducted zero while the contract recorded
    // the punishment. Rewriting the key HERE, on the row itself, is what makes the three
    // surfaces agree - remapping only the reads would leave SLASH naming a key the ledger
    // cannot debit, which is strictly worse than the coherent gap it replaces.
    //
    // WHEN. Called once per block, BEFORE the block's transactions, so a rotation is visible to
    // everything in its activation block; that matches the `activation_block <= blockIndex`
    // semantics every other contract-stake read uses. Runs inside the block transaction, so the
    // rewrites and their journal rows commit (or roll back) with the block.
    //
    // WHICH ROWS. One delegation GOVERNS each (target, source, tick) slot: the matured, un-revoked
    // delegation with the greatest (activation_block, action_index). Selecting all matured
    // delegations instead would let two live delegations rewrite the same rows in opposite
    // directions on every block forever. Its key is written to every valid, never-unstaked
    // contract_stakes row on that slot, INCLUDING rows still inside their activation delay. Once
    // DELEGATION_ROTATE_IN_WINDOW is active, rows inside their deactivation delay are eligible
    // until their deactivation block as well.
    //
    // BOTH STAKE TABLES. The still-slashable contract_unstakes rows on the slot rotate too, even
    // though nothing shows them to a contract. slashContractStake Pass 2 finds cooldown-locked
    // tokens by (target, pubkey, tick); leaving those rows on the old key while the contract is
    // shown the new one would let the cooldown-locked portion of a rotated staker's balance
    // escape every slash - a rotation would become a way to shield funds. 'completed' rows are
    // skipped: they were already refunded and are not slashable. The cooldown sweep keys on
    // action_index/source, never on the pubkey, so refunds are unaffected.
    //
    // REVOKE. DELEGATE v3 ends a delegation's authority (deactivation_block). A slot whose
    // rotation was revoked and has no other governing delegation is reverted to the key the
    // stake was created with, read back from the FIRST journal row for that stake row - a
    // revoked (typically compromised) key must not keep owning the stake in the VM snapshot.
    // The revert is skipped, deterministically, when another source has since claimed that
    // pubkey on any contract stake or delegation: merging two owners under one pubkey would
    // fold them into a single staker entry in the VM snapshot. Such a claim is only possible
    // because the DELEGATE v1 / STAKE v3 collision checks do not reserve a pre-rotation key;
    // reserving it is a separate validity change and would need its own flag-day.
    //
    // DETERMINISM. Every ordering key is replay-stable (block_index, activation_block,
    // action_index); the AUTO_INCREMENT journal id is never ordered on. Returns the applied
    // rotations (audit/tests); an empty array is the common case.
    async materializeContractDelegations(currentBlock, rejectHeldKey, rotateInWindow = false,
        consistentClaims){
        let applied  = [];
        let valid_id = await this.getStatusId('valid');
        if(valid_id === null) return applied;
        let block = Number(currentBlock);
        if(rejectHeldKey === undefined)
            rejectHeldKey = await delegatedSigningKeyGateActive(this, block);
        else
            rejectHeldKey = rejectHeldKey === true;
        if(consistentClaims === undefined)
            consistentClaims = gateRegistry.activeAt(STAKE_OWNERSHIP_CONSISTENCY,
                this.config['NETWORK'], this.config['COIN'], block, null);
        else
            consistentClaims = consistentClaims === true;

        let governing = await governingDelegations(
            this, valid_id, block, rejectHeldKey, consistentClaims);

        // The cooldown table's slashable statuses mirror slashContractStake Pass 2 exactly
        // ('valid' plus 'pending'); a 'completed' row was already refunded and cannot be slashed,
        // so rewriting its key would be noise in the journal.
        let pending_id       = await this.getStatusId('pending');
        let unstakeStatusIds = (pending_id === null) ? [valid_id] : [valid_id, pending_id];

        // Slots under an active delegation; the revert pass below must leave these alone.
        await rotationPasses.rotateGoverned(
            this, governing, valid_id, unstakeStatusIds, block,
            rotateInWindow === true, applied, rejectHeldKey, consistentClaims);

        await rotationPasses.revertUngoverned(
            this, governing, valid_id, unstakeStatusIds, block,
            rotateInWindow === true, applied, rejectHeldKey, consistentClaims);
        return applied;
    },

    async getContractStakeRotationOrigin(targetContractIndex, sourceId, tickId, pubkeyId){
        let rows = await this.doQuery(
            `SELECT r.stake_action_index, r.delegation_action_index,
                    r.prev_signing_pubkey_id, r.new_signing_pubkey_id, r.block_index
             FROM contract_delegation_rotations r
                 JOIN contract_stakes t ON t.action_index = r.stake_action_index
             WHERE r.target_table=?
               AND t.target_contract_index=? AND t.source_id=? AND t.tick_id=?
               AND t.signing_pubkey_id=?
             ORDER BY r.block_index ASC, r.delegation_action_index ASC, r.stake_action_index ASC`,
            ['contract_stakes', Number(targetContractIndex), Number(sourceId), Number(tickId), Number(pubkeyId)]);
        if(rows.length === 0) return null;
        let delegationActionIndex = null;
        for(let row of rows){
            if(Number(row.new_signing_pubkey_id) === Number(pubkeyId))
                delegationActionIndex = Number(row.delegation_action_index);
        }
        return {
            originalPubkeyId: Number(rows[0].prev_signing_pubkey_id),
            delegationActionIndex
        };
    },

    // True when `pubkeyId` is held by a contract stake outside this (target, source, tick) slot,
    // or by any active contract delegation. Guards the revert pass: handing a slot back its
    // original key while someone else holds that key would merge two owners into one staker
    // entry in the VM snapshot. Once consistency is active, any valid foreign stake row
    // remains a claim, matching getContractStakeOwner even after deactivation starts.
    async contractPubkeyClaimedElsewhere(pubkeyId, slotRow, validStatusId, blockIndex,
        mergedSlotQuery, consistentClaims = false){
        if(!mergedSlotQuery){
            let stakeRows = await this.doQuery(
                `SELECT 1 FROM contract_stakes
                 WHERE signing_pubkey_id=? AND status_id=?
                   AND NOT (target_contract_index=? AND source_id=? AND tick_id=?)
                 LIMIT 1`,
                [pubkeyId, validStatusId, Number(slotRow.target_contract_index), slotRow.source_id, slotRow.tick_id]);
            if(stakeRows.length > 0) return true;
            let delegationRows = await this.doQuery(
                `SELECT 1 FROM contract_delegations
                 WHERE signing_pubkey_id=? AND status_id=? AND deactivation_block IS NULL
                 LIMIT 1`,
                [pubkeyId, validStatusId]);
            return delegationRows.length > 0;
        }
        let stakeDeactivation = consistentClaims ? '' : ' AND deactivation_block IS NULL';
        let rows = await this.doQuery(
            `SELECT 1 FROM (
                 SELECT source_id, target_contract_index, tick_id
                 FROM contract_stakes
                 WHERE signing_pubkey_id=? AND status_id=?${stakeDeactivation}
                 UNION ALL
                 SELECT source_id, target_contract_index, tick_id
                 FROM contract_delegations
                 WHERE signing_pubkey_id=? AND status_id=?
                   AND (deactivation_block IS NULL OR deactivation_block > ?)
             ) AS claims
             WHERE NOT (target_contract_index=? AND source_id=? AND tick_id=?)
             LIMIT 1`,
            [pubkeyId, validStatusId, pubkeyId, validStatusId, blockIndex,
                Number(slotRow.target_contract_index), slotRow.source_id, slotRow.tick_id]);
        return rows.length > 0;
    },

    // Append a signing-key rotation to the reorg-restore journal. Mirrors
    // createContractSlashDebit: prev_signing_pubkey_id is copied back verbatim on rollback, so
    // the restored value is byte-identical to a from-genesis replay's.
    async createContractDelegationRotation(targetTable, delegationActionIndex, stakeActionIndex, prevPubkeyId, newPubkeyId, blockIndex){
        let query = `INSERT INTO contract_delegation_rotations
                        (target_table, delegation_action_index, stake_action_index,
                         prev_signing_pubkey_id, new_signing_pubkey_id, block_index)
                     VALUES (?, ?, ?, ?, ?, ?)`;
        await this.doQuery(query, [String(targetTable), Number(delegationActionIndex), Number(stakeActionIndex),
            Number(prevPubkeyId), Number(newPubkeyId), Number(blockIndex)]);
    },

};

async function governingDelegations(db, valid_id, block, rejectHeldKey, consistentClaims){
    let heldSelect = rejectHeldKey ? `,
                ((SELECT COUNT(*) FROM contract_stakes cs
                  WHERE cs.signing_pubkey_id=d.signing_pubkey_id AND cs.status_id=?
                    ${consistentClaims ? '' : 'AND cs.deactivation_block IS NULL'}
                    AND NOT (cs.target_contract_index=d.target_contract_index
                             AND cs.source_id=d.source_id AND cs.tick_id=d.tick_id))
                 + (SELECT COUNT(*) FROM contract_delegations cd
                    WHERE cd.signing_pubkey_id=d.signing_pubkey_id AND cd.status_id=?
                      AND (cd.deactivation_block IS NULL OR cd.deactivation_block > ?)
                      AND NOT (cd.target_contract_index=d.target_contract_index
                               AND cd.source_id=d.source_id AND cd.tick_id=d.tick_id)))
                   AS foreign_claim_count` : ', 0 AS foreign_claim_count';
    let query = `SELECT d.action_index, d.source_id, d.signing_pubkey_id,
                        d.target_contract_index, d.tick_id ${heldSelect}
                 FROM (
                     SELECT eligible.*,
                            ROW_NUMBER() OVER (
                                PARTITION BY eligible.target_contract_index, eligible.source_id, eligible.tick_id
                                ORDER BY eligible.activation_block DESC, eligible.action_index DESC
                            ) AS slot_rank
                     FROM (${LIVE_DELEGATIONS}) eligible
                 ) d
                 WHERE d.slot_rank=1
                 ORDER BY d.activation_block ASC, d.action_index ASC`;
    let heldArgs = rejectHeldKey ? [valid_id, valid_id, block] : [];
    return db.doQuery(query, [...heldArgs, ...liveDelegationArgs(valid_id, block)]);
}

// Delegations in force at a block, as two disjoint ranges of delegation_active_window, so
// rows a slot has already retired are never visited.
const LIVE_DELEGATIONS = `
                         SELECT d.* FROM contract_delegations d FORCE INDEX (delegation_active_window)
                         WHERE d.status_id=? AND d.deactivation_block IS NULL AND d.tick_id IS NOT NULL AND d.activation_block <= ?
                         UNION ALL
                         SELECT d.* FROM contract_delegations d FORCE INDEX (delegation_active_window)
                         WHERE d.status_id=? AND d.deactivation_block > ? AND d.tick_id IS NOT NULL AND d.activation_block <= ?`;
const liveDelegationArgs = (valid_id, block) => [valid_id, block, valid_id, block, block];

// The two passes of materializeContractDelegations, kept off the exported object so
// Database.prototype gains no method. Both append every rotation they apply to `applied`.
const rotationPasses = {
    // Step 1, per governing delegation: rotate its slot's stake and cooldown rows onto the
    // delegated key. Prefetch each table once, then preserve the governing and row order.
    async rotateGoverned(db, governing, valid_id, unstakeStatusIds, block,
        rotateInWindow, applied, rejectHeldKey, consistentClaims){
        let stakeRows = await pendingGovernedRows(
            db, 'contract_stakes', valid_id, unstakeStatusIds, block, rotateInWindow);
        let unstakeRows = await pendingGovernedRows(
            db, 'contract_unstakes', valid_id, unstakeStatusIds, block, rotateInWindow);
        for(let d of governing){
            if(rejectHeldKey && Number(d.foreign_claim_count) > 0) continue;
            // Rows that already carry the delegated key are skipped, so a materialized rotation
            // is a no-op on every later block (and writes no further journal rows).
            for(let row of (stakeRows.get(String(d.action_index)) || [])){
                applied.push(await db.rotateContractStakeKey(
                    'contract_stakes', row, d.action_index, d.signing_pubkey_id, block));
                if(consistentClaims || row.deactivation_block === null)
                    adjustClaimCounts(governing, row, row.signing_pubkey_id,
                        d.signing_pubkey_id, 'signing_pubkey_id');
            }
            for(let row of (unstakeRows.get(String(d.action_index)) || []))
                applied.push(await db.rotateContractStakeKey('contract_unstakes', row, d.action_index, d.signing_pubkey_id, block));
        }
    },

    async revertUngoverned(db, governing, valid_id, unstakeStatusIds, block,
        rotateInWindow, applied, mergedSlotQuery, consistentClaims){
        // 2. Revert pass: rows on a slot with no governing delegation that still carry a
        //    delegated key go back to the prev_signing_pubkey_id of their FIRST journal row,
        //    ordered by (block_index, delegation_action_index); that tiebreak is defensive.
        let governed = new Set(governing.map(slotKey));
        let stakeWindow = rotateInWindow
            ? 'AND (t.deactivation_block IS NULL OR t.deactivation_block > ?)'
            : 'AND t.deactivation_block IS NULL';
        for(let spec of [{ table: 'contract_stakes',   extra: stakeWindow,
                           args: rotateInWindow ? [valid_id, block] : [valid_id] },
                         { table: 'contract_unstakes', extra: '', args: unstakeStatusIds }]){
            let rotated = (await pendingReverts(db, spec, valid_id, block, mergedSlotQuery,
                consistentClaims)).filter(row => !governed.has(slotKey(row)));
            for(let i = 0; i < rotated.length; i++){
                let row = rotated[i];
                if(String(row.current_pubkey_id) === String(row.original_pubkey_id)) continue;
                if(Number(row.foreign_claim_count) > 0) continue;
                applied.push(await db.rotateContractStakeKey(spec.table,
                    { action_index: row.stake_action_index, signing_pubkey_id: row.current_pubkey_id },
                    row.delegation_action_index, row.original_pubkey_id, block));
                let isClaimSource = !mergedSlotQuery || consistentClaims || row.deactivation_block === null;
                if(spec.table === 'contract_stakes' && isClaimSource)
                    adjustClaimCounts(rotated.slice(i + 1), row, row.current_pubkey_id,
                        row.original_pubkey_id, 'original_pubkey_id');
            }
        }
    },
};

async function pendingReverts(db, spec, valid_id, block, mergedSlotQuery, consistentClaims){
    let status = spec.table === 'contract_stakes'
        ? 't.status_id=?' : `t.status_id IN (${spec.args.map(() => '?').join(',')})`;
    let claimSelect = mergedSlotQuery
        ? `((SELECT COUNT(*) FROM contract_stakes cs
             WHERE cs.signing_pubkey_id=f.prev_signing_pubkey_id AND cs.status_id=?
               ${consistentClaims ? '' : 'AND cs.deactivation_block IS NULL'}
               AND NOT (cs.target_contract_index=t.target_contract_index
                        AND cs.source_id=t.source_id AND cs.tick_id=t.tick_id))
            + (SELECT COUNT(*) FROM contract_delegations cd
               WHERE cd.signing_pubkey_id=f.prev_signing_pubkey_id AND cd.status_id=?
                 AND (cd.deactivation_block IS NULL OR cd.deactivation_block > ?)
                 AND NOT (cd.target_contract_index=t.target_contract_index
                          AND cd.source_id=t.source_id AND cd.tick_id=t.tick_id)))`
        : `((SELECT COUNT(*) FROM contract_stakes cs
             WHERE cs.signing_pubkey_id=f.prev_signing_pubkey_id AND cs.status_id=?
               AND NOT (cs.target_contract_index=t.target_contract_index
                        AND cs.source_id=t.source_id AND cs.tick_id=t.tick_id))
            + (SELECT COUNT(*) FROM contract_delegations cd
               WHERE cd.signing_pubkey_id=f.prev_signing_pubkey_id AND cd.status_id=?
                 AND cd.deactivation_block IS NULL))`;
    let claimArgs = mergedSlotQuery ? [valid_id, valid_id, block] : [valid_id, valid_id];
    // Driven from the table's live rows, each with one ordered stake_row seek for its first
    // journal block, so a row rotated by many delegations reads no more than one rotation.
    let query = `SELECT STRAIGHT_JOIN f.stake_action_index, f.delegation_action_index,
                        f.prev_signing_pubkey_id AS original_pubkey_id,
                        t.signing_pubkey_id AS current_pubkey_id,
                        t.target_contract_index, t.source_id, t.tick_id,
                        ${spec.table === 'contract_stakes' ? 't.deactivation_block' : 'NULL AS deactivation_block'},
                        ${claimSelect} AS foreign_claim_count
                 FROM ${spec.table} t
                     JOIN contract_delegation_rotations f FORCE INDEX (stake_row)
                       ON f.target_table=? AND f.stake_action_index=t.action_index
                      AND f.block_index=(SELECT r.block_index FROM contract_delegation_rotations r FORCE INDEX (stake_row)
                          WHERE r.target_table=? AND r.stake_action_index=t.action_index
                          ORDER BY r.block_index ASC LIMIT 1)
                 WHERE ${status} ${spec.extra}
                   AND t.signing_pubkey_id <> f.prev_signing_pubkey_id
                   AND NOT EXISTS (SELECT 1 FROM contract_delegation_rotations e FORCE INDEX (stake_row)
                       WHERE e.target_table = f.target_table
                         AND e.stake_action_index = f.stake_action_index
                         AND e.block_index = f.block_index
                         AND e.delegation_action_index < f.delegation_action_index)
                 ORDER BY t.action_index ASC`;
    return db.doQuery(query, [...claimArgs, spec.table, spec.table, ...spec.args]);
}

async function pendingGovernedRows(db, table, valid_id, unstakeStatusIds, block, rotateInWindow){
    let isStake = table === 'contract_stakes';
    let status = isStake
        ? 't.status_id=?'
        : `t.status_id IN (${unstakeStatusIds.map(() => '?').join(',')})`;
    let window = isStake
        ? (rotateInWindow
            ? 'AND (t.deactivation_block IS NULL OR t.deactivation_block > ?)'
            : 'AND t.deactivation_block IS NULL')
        : '';
    let query = `SELECT d.action_index AS delegation_action_index,
                        t.action_index, t.signing_pubkey_id,
                        ${isStake ? 't.deactivation_block' : 'NULL AS deactivation_block'}
                 FROM (
                     SELECT eligible.*,
                            ROW_NUMBER() OVER (
                                PARTITION BY eligible.target_contract_index, eligible.source_id, eligible.tick_id
                                ORDER BY eligible.activation_block DESC, eligible.action_index DESC
                            ) AS slot_rank
                     FROM (${LIVE_DELEGATIONS}) eligible
                 ) d
                     JOIN ${table} t
                       ON t.target_contract_index=d.target_contract_index
                      AND t.source_id=d.source_id AND t.tick_id=d.tick_id
                 WHERE d.slot_rank=1
                   AND ${status} ${window}
                   AND t.signing_pubkey_id<>d.signing_pubkey_id
                 ORDER BY d.activation_block ASC, d.action_index ASC, t.action_index ASC`;
    let args = [...liveDelegationArgs(valid_id, block),
        ...(isStake ? [valid_id, ...(rotateInWindow ? [block] : [])] : unstakeStatusIds)];
    let rows = await db.doQuery(query, args);
    let grouped = new Map();
    for(let row of rows){
        let key = String(row.delegation_action_index);
        if(!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(row);
    }
    return grouped;
}

function adjustClaimCounts(candidates, changedRow, oldPubkeyId, newPubkeyId, keyField){
    for(let candidate of candidates){
        if(sameSlot(candidate, changedRow)) continue;
        if(String(candidate[keyField]) === String(oldPubkeyId))
            candidate.foreign_claim_count = Number(candidate.foreign_claim_count) - 1;
        if(String(candidate[keyField]) === String(newPubkeyId))
            candidate.foreign_claim_count = Number(candidate.foreign_claim_count) + 1;
    }
}

function slotKey(row){
    return [row.target_contract_index, row.source_id, row.tick_id].map(String).join('|');
}

function sameSlot(a, b){
    return String(a.target_contract_index) === String(b.target_contract_index) &&
        String(a.source_id) === String(b.source_id) && String(a.tick_id) === String(b.tick_id);
}

async function delegatedSigningKeyGateActive(db, block){
    let indexer = db.indexer;
    let actions = indexer && indexer.actions;
    let protocolChanges = actions && actions.protocolChanges;
    if(!protocolChanges || typeof protocolChanges.isEnabled !== 'function') return false;
    return await protocolChanges.isEnabled('STAKE_DELEGATED_SIGNING_KEY', block);
}
