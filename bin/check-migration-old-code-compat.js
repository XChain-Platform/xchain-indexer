#!/usr/bin/env node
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
 * Prove that the migrations pending against a DEPLOYED ref are additive and
 * old-code-compatible, before they are applied to anything that matters.
 *
 * The migration-compatibility gate requires: "every pre-window migration
 * proven additive and old-code-compatible (old suite green against the migrated
 * schema)". Driven by bin/check-migration-old-code-compat.sh, which provisions
 * the throwaway database; this file is the assertions.
 *
 * WHY NOT JUST RUN THE OLD SUITE
 * ------------------------------
 * Because it would not test the migration. The DB-backed tiers BUILD their own
 * schema from src/sql at setup, so the old suite run against its own fresh
 * schema never meets a migrated one, and would report green whatever the
 * migration did. The gate's wording describes the intent; this is the operation
 * that actually has the property.
 *
 * WHAT IT SIMULATES: the rollout's migrate step, exactly
 * -------------------------------------
 *   1. build the schema for the affected tables AT THE DEPLOYED REF and populate
 *      it, so pre-existing rows are in the picture,
 *   2. seed `schema_migrations` the way that host's ledger really looks, so the
 *      pending set is the host's pending set and not "all of them",
 *   3. run the REAL runMigrations({includeManual:true}) from the batch tree, the
 *      same code path src/db/migration/migrate.js drives, and
 *   4. run OLD code's statements against the migrated schema.
 *
 * Step 4 is the point. Between the rollout's migrate step and its halt step, the
 * migrated schema is being served by code that predates it, so old statements
 * are the deployed reality and the thing that must not break.
 *
 * THE OLD-STATEMENT SET IS MAINTAINED, NOT DISCOVERED
 * ---------------------------------------------------
 * OLD_STATEMENTS below is keyed by table and holds statements copied verbatim
 * out of `git show <ref>:src/db.js`. It is deliberately not generated: the
 * point is to exercise what old code really sends, and a generator would either
 * re-derive it from the NEW code (wrong tree) or invent plausible SQL (proves
 * nothing). When a migration touches a table with no entry here, the run FAILS
 * rather than passing silently, because a green run over a table nobody wrote
 * statements for is the false green this whole gate exists to avoid.
 *
 * Env: DB_HOST DB_PORT DB_USER DB_PASS DB_NAME OLD_REF REPO
 */

'use strict';

const { execFileSync } = require('child_process');
const crypto           = require('crypto');
const path             = require('path');
const fs               = require('fs');

const REPO    = process.env.REPO || path.join(__dirname, '..');
const OLD_REF = process.env.OLD_REF;
const DB_NAME = process.env.DB_NAME;

// Refused inside main() rather than at load, so the unit test that drives the
// admission-table statements below can require this file without a database.
function requireVenueEnv(){
    if(!OLD_REF || !DB_NAME || !process.env.DB_HOST){
        console.error('check-migration-old-code-compat: OLD_REF, DB_NAME and DB_HOST are required ' +
                      '(run it through bin/check-migration-old-code-compat.sh).');
        process.exit(2);
    }
}

const Database = require(path.join(REPO, 'src/db'));
const config   = require(path.join(REPO, 'src/config.js'));
const Utility  = require(path.join(REPO, 'src/utility.js'));

// Statements copied verbatim from the OLD tree. Extend this when a migration
// touches a table that is not listed; an unlisted affected table fails the run.
const OLD_STATEMENTS = {
    // Copied verbatim from `git show a58d3004b6da26b4fb4f1fcef5d01afc40744a1f:src/db/blocks/index.js`.
    blocks: {
        insert: 'INSERT INTO blocks (block_time, ledger_hash_id, actions_hash_id, contract_hash_id, state_hash_id, block_index) values (?, ?, ?, ?, ?, ?)',
        update: `UPDATE
                        blocks
                    SET
                        block_time=?,
                        ledger_hash_id=?,
                        actions_hash_id=?,
                        contract_hash_id=?,
                        state_hash_id=?
                    WHERE
                        block_index=?`,
        exists: 'SELECT id FROM blocks WHERE block_index=? LIMIT 1',
    },
    // Copied verbatim from `git show a58d3004b6da26b4fb4f1fcef5d01afc40744a1f:src/db/contracts/index.js`.
    contracts: {
        exists: 'SELECT action_index FROM contracts WHERE action_index=? LIMIT 1',
        update: `UPDATE contracts SET
                        source_id=?, code=?, code_hash=?, api_version=?, status_id=?, block_index=?,
                        cooldown_blocks=?, slash_destination_id=?,
                        meta_name=?, meta_description=?, meta_version=?, meta_json=?
                    WHERE action_index=?`,
        insert: `INSERT INTO contracts
                        (source_id, code, code_hash, api_version, status_id, block_index,
                         cooldown_blocks, slash_destination_id,
                         meta_name, meta_description, meta_version, meta_json, action_index)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    },
    // Copied verbatim from `git show a58d3004b6da26b4fb4f1fcef5d01afc40744a1f:src/db/contracts/index.js`.
    contract_executions: {
        exists: 'SELECT action_index FROM contract_executions WHERE action_index=? LIMIT 1',
        update: `UPDATE contract_executions SET
                        contract_index=?, caller_id=?, method_name=?, input_params=?,
                        gas_used=?, gas_limit=?, status_id=?, error_message=?,
                        emitted_count=?, block_index=?,
                        assembler_action_index=?, fee_payment_mode=?
                    WHERE action_index=?`,
        insert: `INSERT INTO contract_executions
                        (contract_index, caller_id, method_name, input_params,
                         gas_used, gas_limit, status_id, error_message,
                         emitted_count, block_index,
                         assembler_action_index, fee_payment_mode, action_index)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    },
    // Copied verbatim from `git show 43604c50c35d328cc1a8fcff48e64077f35e57f1:src/db/coinpays/index.js`.
    coinpay_statuses: {
        exists: `SELECT
                            action_index
                        FROM
                            coinpay_statuses
                        WHERE
                            action_index=? AND
                            coinpay_action_index=?`,
        update: `UPDATE
                        coinpay_statuses
                    SET
                        status_id=?
                    WHERE
                        action_index=? AND
                        coinpay_action_index=?`,
        insert: `INSERT INTO coinpay_statuses (status_id, action_index, coinpay_action_index) values (?, ?, ?)`,
        expired: `SELECT
                        co.action_index,
                        co.expiration
                    FROM
                        coinpay_obligations co
                        INNER JOIN coinpay_statuses s1 ON (s1.coinpay_action_index=co.action_index)
                        INNER JOIN index_statuses   s2 ON (s2.id=s1.status_id)
                    WHERE
                        s1.action_index = (
                            SELECT
                                MAX(s3.action_index)
                            FROM
                                coinpay_statuses s3
                            WHERE
                                s3.coinpay_action_index=co.action_index
                        ) AND
                        s2.status='pending_coinpay' AND
                        co.expiration < ?
                    ORDER BY co.action_index ASC`,
        expiredAt: `SELECT
                        co.action_index,
                        co.expiration
                    FROM
                        coinpay_obligations co
                        INNER JOIN coinpay_statuses s1 ON (s1.coinpay_action_index=co.action_index)
                        INNER JOIN index_statuses   s2 ON (s2.id=s1.status_id)
                    WHERE
                        s1.action_index = (
                            SELECT
                                MAX(s3.action_index)
                            FROM
                                coinpay_statuses s3
                            WHERE
                                s3.coinpay_action_index=co.action_index
                        ) AND
                        s2.status='pending_coinpay' AND
                        co.expiration <= ?
                    ORDER BY co.action_index ASC`,
    },
    gated_files: {
        insert: 'INSERT INTO gated_files (action_index, gate_ticker, encryption_method, key_hash, status_id, raw_data) values (?, ?, ?, ?, ?, ?)',
        update: 'UPDATE gated_files SET gate_ticker=?, encryption_method=?, key_hash=?, status_id=?, raw_data=? WHERE action_index=?',
        exists: 'SELECT action_index FROM gated_files WHERE action_index=?',
        rawFetch: 'SELECT raw_data FROM gated_files WHERE action_index=? LIMIT 1',
        activeHashes: `SELECT DISTINCT gf.key_hash
                 FROM gated_files gf
                 INNER JOIN index_statuses s ON s.id = gf.status_id
                 WHERE gf.gate_ticker = ?
                   AND s.status = 'valid'`,
    },
    state_checkpoints: {
        insert: `INSERT INTO state_checkpoints (chain, network, block_index, block_hash, ledger_hash,
                     actions_hash, contract_hash, checkpoint_seq, snapshot_block, validator_signatures)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]')`,
    },
    // From the pre-ANCHOR-v7 db.createAnchorAction. It names no section_index and keys
    // the exists-probe / UPDATE on action_index alone, which is exactly what the
    // (action_index, section_index) primary key must not break: the added column has to
    // carry a usable DEFAULT for the INSERT, and the widened key must still admit an old
    // writer's single row per action.
    anchor_actions: {
        insert: `INSERT INTO anchor_actions
                        (version, chain, network, block_index, block_hash, ledger_hash, actions_hash,
                         contract_hash, checkpoint_seq, snapshot_block, state_root, state_root_version,
                         block_merkle_root, block_merkle_version, match_batch_seq, match_count,
                         batch_crc32, total_chunks, chunk_index, archive_b64, validator_signatures,
                         publisher, publisher_attestations,
                         status_id, block_index_doge, action_index)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        update: `UPDATE anchor_actions SET version=?, chain=?, network=?, block_index=?, block_hash=?,
                        ledger_hash=?, actions_hash=?, contract_hash=?, checkpoint_seq=?, snapshot_block=?,
                        state_root=?, state_root_version=?, block_merkle_root=?, block_merkle_version=?,
                        match_batch_seq=?, match_count=?, batch_crc32=?, total_chunks=?, chunk_index=?,
                        archive_b64=?, validator_signatures=?, publisher=?, publisher_attestations=?,
                        status_id=?, block_index_doge=?
                 WHERE action_index=?`,
        exists: 'SELECT action_index FROM anchor_actions WHERE action_index=? LIMIT 1',
        maxSeq: `SELECT MAX(a.checkpoint_seq) AS max_seq
                   FROM anchor_actions a
                   JOIN index_statuses s ON s.id = a.status_id
                  WHERE a.chain = ? AND a.network = ?
                    AND s.status IN ('valid', 'unverified')`,
    },
    // From `git show b5c8fcf:src/stateCommitment.js` (the ref six of the fleet's nine
    // indexers were running on 2026-07-29). Seven columns named, so the migrations
    // that add contract_state_root and the escrow shadow column have to be
    // nullable or defaulted for this to keep working.
    state_tree_roots: {
        insert: `INSERT INTO state_tree_roots
                    (chain, network, block_index, balances_root, stakes_root, state_root, block_merkle_root)
                 VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE
                    balances_root=VALUES(balances_root), stakes_root=VALUES(stakes_root),
                    state_root=VALUES(state_root), block_merkle_root=VALUES(block_merkle_root)`,
        priorRoot: 'SELECT balances_root FROM state_tree_roots WHERE chain=? AND network=? AND block_index=? LIMIT 1',
    },
    // ── The seven mirror-admission tables (2026-09-16-admission-height.sql) ─────────
    // What an OLD mirror really sends, copied from origin/develop aca3678f (the ref the
    // barrier-family seam was cut at; re-copy from the deployed ref when it differs):
    //   insert - src/hub/hub_db_sync/row_upserts.js mirrorUpsertSql, which composes the
    //            INSERT by NAME over the columns the LOCAL table carries, so an old mirror
    //            names no admission column and the migrated column must take NULL;
    //   read   - the consuming select in src/db/* with its clock bound written out, the
    //            `effective_time <= ?` form every read takes below the consumer activation
    //            (the same bytes the new code emits there, so old and new reads agree).
    // Each is driven by seedAdmissionMirrorRows / exerciseAdmissionMirrorRows below over
    // ADMISSION_MIRROR_ROWS, so a table listed here is a table exercised there.
    // The natural-key insert with the one upsertable link column (batch_action_index).
    attestation_responses: {
        insert: [
            'INSERT INTO attestation_responses (`network`, `request_id`, `provider_id`, `status`, `response_hash`, `effective_time`, `signer_pubkeys`, `signatures`, `batch_action_index`)',
            ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            ' ON DUPLICATE KEY UPDATE',
            '    batch_action_index = COALESCE(batch_action_index, VALUES(batch_action_index))',
        ].join('\n'),
        read: `SELECT request_id, provider_id, status, response_payload, response_hash, meta,
                      effective_time, signer_pubkeys, signatures, widen, batch_action_index
                 FROM attestation_responses
                 WHERE network = ? AND effective_time <= ? AND request_id IN (?, ?)`,
    },
    // The revive-aware ODKU keyed on (effective_time, status rank) with monotonic fences.
    cross_chain_matches: {
        insert: [
            'INSERT INTO cross_chain_matches (`match_id`, `snapshot_block`, `network`, `a_chain`, `a_action_index`, `a_amount`, `a_payout_addr`, `b_chain`, `b_action_index`, `b_amount`, `b_payout_addr`, `effective_time`, `validator_signatures`, `status`, `anchor_txid`, `a_push_generation`, `b_push_generation`)',
            ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            ' ON DUPLICATE KEY UPDATE',
            '    `snapshot_block` = IF((VALUES(`effective_time`) > `effective_time` OR (VALUES(`effective_time`) = `effective_time` AND IF(VALUES(`status`) = \'finalized\', 0, 1) >= IF(`status` = \'finalized\', 0, 1))), VALUES(`snapshot_block`), `snapshot_block`),',
            '    `network` = IF((VALUES(`effective_time`) > `effective_time` OR (VALUES(`effective_time`) = `effective_time` AND IF(VALUES(`status`) = \'finalized\', 0, 1) >= IF(`status` = \'finalized\', 0, 1))), VALUES(`network`), `network`),',
            '    `a_chain` = IF((VALUES(`effective_time`) > `effective_time` OR (VALUES(`effective_time`) = `effective_time` AND IF(VALUES(`status`) = \'finalized\', 0, 1) >= IF(`status` = \'finalized\', 0, 1))), VALUES(`a_chain`), `a_chain`),',
            '    `a_action_index` = IF((VALUES(`effective_time`) > `effective_time` OR (VALUES(`effective_time`) = `effective_time` AND IF(VALUES(`status`) = \'finalized\', 0, 1) >= IF(`status` = \'finalized\', 0, 1))), VALUES(`a_action_index`), `a_action_index`),',
            '    `a_amount` = IF((VALUES(`effective_time`) > `effective_time` OR (VALUES(`effective_time`) = `effective_time` AND IF(VALUES(`status`) = \'finalized\', 0, 1) >= IF(`status` = \'finalized\', 0, 1))), VALUES(`a_amount`), `a_amount`),',
            '    `a_payout_addr` = IF((VALUES(`effective_time`) > `effective_time` OR (VALUES(`effective_time`) = `effective_time` AND IF(VALUES(`status`) = \'finalized\', 0, 1) >= IF(`status` = \'finalized\', 0, 1))), VALUES(`a_payout_addr`), `a_payout_addr`),',
            '    `b_chain` = IF((VALUES(`effective_time`) > `effective_time` OR (VALUES(`effective_time`) = `effective_time` AND IF(VALUES(`status`) = \'finalized\', 0, 1) >= IF(`status` = \'finalized\', 0, 1))), VALUES(`b_chain`), `b_chain`),',
            '    `b_action_index` = IF((VALUES(`effective_time`) > `effective_time` OR (VALUES(`effective_time`) = `effective_time` AND IF(VALUES(`status`) = \'finalized\', 0, 1) >= IF(`status` = \'finalized\', 0, 1))), VALUES(`b_action_index`), `b_action_index`),',
            '    `b_amount` = IF((VALUES(`effective_time`) > `effective_time` OR (VALUES(`effective_time`) = `effective_time` AND IF(VALUES(`status`) = \'finalized\', 0, 1) >= IF(`status` = \'finalized\', 0, 1))), VALUES(`b_amount`), `b_amount`),',
            '    `b_payout_addr` = IF((VALUES(`effective_time`) > `effective_time` OR (VALUES(`effective_time`) = `effective_time` AND IF(VALUES(`status`) = \'finalized\', 0, 1) >= IF(`status` = \'finalized\', 0, 1))), VALUES(`b_payout_addr`), `b_payout_addr`),',
            '    `validator_signatures` = IF((VALUES(`effective_time`) > `effective_time` OR (VALUES(`effective_time`) = `effective_time` AND IF(VALUES(`status`) = \'finalized\', 0, 1) >= IF(`status` = \'finalized\', 0, 1))), VALUES(`validator_signatures`), `validator_signatures`),',
            '    `status` = IF((VALUES(`effective_time`) > `effective_time` OR (VALUES(`effective_time`) = `effective_time` AND IF(VALUES(`status`) = \'finalized\', 0, 1) >= IF(`status` = \'finalized\', 0, 1))), VALUES(`status`), `status`),',
            '    `effective_time` = IF((VALUES(`effective_time`) > `effective_time` OR (VALUES(`effective_time`) = `effective_time` AND IF(VALUES(`status`) = \'finalized\', 0, 1) >= IF(`status` = \'finalized\', 0, 1))), VALUES(`effective_time`), `effective_time`),',
            '    `a_push_generation` = GREATEST(COALESCE(`a_push_generation`, 0), COALESCE(VALUES(`a_push_generation`), 0)),',
            '    `b_push_generation` = GREATEST(COALESCE(`b_push_generation`, 0), COALESCE(VALUES(`b_push_generation`), 0)),',
            '    anchor_txid = COALESCE(anchor_txid, VALUES(anchor_txid))',
        ].join('\n'),
        read: `SELECT * FROM cross_chain_matches
                 WHERE status = 'finalized' AND network = ? AND effective_time <= ? AND (a_chain = ? OR b_chain = ?)
                 ORDER BY snapshot_block ASC, match_id ASC`,
    },
    // The status-gated ODKU with the push_generation fence assigned LAST.
    cross_chain_calls: {
        insert: [
            'INSERT INTO cross_chain_calls (`call_id`, `phase`, `snapshot_block`, `network`, `source_chain`, `source_action_index`, `source_contract_index`, `target_chain`, `target_contract_index`, `method`, `params_json`, `gas_limit`, `effective_time`, `validator_signatures`, `status`, `push_generation`)',
            ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            ' ON DUPLICATE KEY UPDATE',
            '    `snapshot_block` = IF(VALUES(status) = \'finalized\' AND COALESCE(VALUES(`push_generation`), 0) >= COALESCE(`push_generation`, 0), VALUES(`snapshot_block`), `snapshot_block`),',
            '    `network` = IF(VALUES(status) = \'finalized\' AND COALESCE(VALUES(`push_generation`), 0) >= COALESCE(`push_generation`, 0), VALUES(`network`), `network`),',
            '    `source_chain` = IF(VALUES(status) = \'finalized\' AND COALESCE(VALUES(`push_generation`), 0) >= COALESCE(`push_generation`, 0), VALUES(`source_chain`), `source_chain`),',
            '    `source_action_index` = IF(VALUES(status) = \'finalized\' AND COALESCE(VALUES(`push_generation`), 0) >= COALESCE(`push_generation`, 0), VALUES(`source_action_index`), `source_action_index`),',
            '    `source_contract_index` = IF(VALUES(status) = \'finalized\' AND COALESCE(VALUES(`push_generation`), 0) >= COALESCE(`push_generation`, 0), VALUES(`source_contract_index`), `source_contract_index`),',
            '    `target_chain` = IF(VALUES(status) = \'finalized\' AND COALESCE(VALUES(`push_generation`), 0) >= COALESCE(`push_generation`, 0), VALUES(`target_chain`), `target_chain`),',
            '    `target_contract_index` = IF(VALUES(status) = \'finalized\' AND COALESCE(VALUES(`push_generation`), 0) >= COALESCE(`push_generation`, 0), VALUES(`target_contract_index`), `target_contract_index`),',
            '    `method` = IF(VALUES(status) = \'finalized\' AND COALESCE(VALUES(`push_generation`), 0) >= COALESCE(`push_generation`, 0), VALUES(`method`), `method`),',
            '    `params_json` = IF(VALUES(status) = \'finalized\' AND COALESCE(VALUES(`push_generation`), 0) >= COALESCE(`push_generation`, 0), VALUES(`params_json`), `params_json`),',
            '    `gas_limit` = IF(VALUES(status) = \'finalized\' AND COALESCE(VALUES(`push_generation`), 0) >= COALESCE(`push_generation`, 0), VALUES(`gas_limit`), `gas_limit`),',
            '    `effective_time` = IF(VALUES(status) = \'finalized\' AND COALESCE(VALUES(`push_generation`), 0) >= COALESCE(`push_generation`, 0), VALUES(`effective_time`), `effective_time`),',
            '    `validator_signatures` = IF(VALUES(status) = \'finalized\' AND COALESCE(VALUES(`push_generation`), 0) >= COALESCE(`push_generation`, 0), VALUES(`validator_signatures`), `validator_signatures`),',
            '    status = IF(VALUES(status) = \'finalized\' AND COALESCE(VALUES(`push_generation`), 0) >= COALESCE(`push_generation`, 0), \'finalized\', status),',
            '    `push_generation` = GREATEST(COALESCE(`push_generation`, 0), COALESCE(VALUES(`push_generation`), 0))',
        ].join('\n'),
        read: `SELECT * FROM cross_chain_calls
                 WHERE phase = 'dispatch' AND status = 'finalized' AND network = ?
                   AND target_chain = ? AND effective_time <= ?
                 ORDER BY snapshot_block ASC, call_id ASC`,
    },
    // Plain INSERT IGNORE: the bridge tables have no in-place upgrade path.
    bridge_transfers: {
        insert: [
            'INSERT IGNORE INTO bridge_transfers (transfer_id, snapshot_block, network, src_chain, src_action_index, src_address, dest_chain, dest_address, tick, decimals, amount, effective_time, validator_signatures, status, push_generation)',
            ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ].join('\n'),
        read: `SELECT * FROM bridge_transfers
                 WHERE status = 'finalized' AND network = ? AND effective_time <= ? AND dest_chain = ?
                 ORDER BY snapshot_block ASC, transfer_id ASC`,
    },
    // Plain INSERT IGNORE, as bridge_transfers.
    policy_snapshots: {
        insert: [
            'INSERT IGNORE INTO policy_snapshots (snapshot_id, snapshot_block, origin_chain, tick, policy_seq, origin_block, policy_hash, effective_time, network, validator_signatures, status, push_generation)',
            ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ].join('\n'),
        read: `SELECT * FROM policy_snapshots
                 WHERE status = 'finalized' AND network = ? AND effective_time <= ?`,
    },
    // The skipped-to-finalized upgrade path, keyed on VALUES(status).
    price_snapshots: {
        insert: [
            'INSERT INTO price_snapshots (`round_number`, `coin_pair`, `price`, `reference_block`, `block_timestamp`, `validator_count`, `consensus_proof`, `status`, `push_generation`)',
            ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            ' ON DUPLICATE KEY UPDATE',
            '    `price` = IF(VALUES(status) = \'finalized\', VALUES(`price`), `price`),',
            '    `reference_block` = IF(VALUES(status) = \'finalized\', VALUES(`reference_block`), `reference_block`),',
            '    `block_timestamp` = IF(VALUES(status) = \'finalized\', VALUES(`block_timestamp`), `block_timestamp`),',
            '    `validator_count` = IF(VALUES(status) = \'finalized\', VALUES(`validator_count`), `validator_count`),',
            '    `consensus_proof` = IF(VALUES(status) = \'finalized\', VALUES(`consensus_proof`), `consensus_proof`),',
            '    `push_generation` = IF(VALUES(status) = \'finalized\', VALUES(`push_generation`), `push_generation`),',
            '    status = IF(VALUES(status) = \'finalized\', \'finalized\', status)',
        ].join('\n'),
        read: `SELECT price, round_number, block_timestamp
                 FROM price_snapshots
                 WHERE coin_pair = ? AND status = 'finalized' AND price IS NOT NULL
                   AND block_timestamp BETWEEN ? AND ?
                 ORDER BY block_timestamp DESC, round_number DESC`,
    },
    // The generation-fenced in-place upgrade; push_generation is gate and target, so LAST.
    oracle_prices: {
        insert: [
            'INSERT INTO oracle_prices (`source_address`, `source_chain`, `coin`, `tick`, `fiat`, `value`, `block_time`, `effective_at`, `action_index`, `push_generation`)',
            ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            ' ON DUPLICATE KEY UPDATE',
            '    `source_address` = IF(VALUES(`push_generation`) >= `push_generation`, VALUES(`source_address`), `source_address`),',
            '    `coin` = IF(VALUES(`push_generation`) >= `push_generation`, VALUES(`coin`), `coin`),',
            '    `tick` = IF(VALUES(`push_generation`) >= `push_generation`, VALUES(`tick`), `tick`),',
            '    `fiat` = IF(VALUES(`push_generation`) >= `push_generation`, VALUES(`fiat`), `fiat`),',
            '    `value` = IF(VALUES(`push_generation`) >= `push_generation`, VALUES(`value`), `value`),',
            '    `block_time` = IF(VALUES(`push_generation`) >= `push_generation`, VALUES(`block_time`), `block_time`),',
            '    `effective_at` = IF(VALUES(`push_generation`) >= `push_generation`, VALUES(`effective_at`), `effective_at`),',
            '    push_generation = IF(VALUES(`push_generation`) >= `push_generation`, VALUES(`push_generation`), `push_generation`)',
        ].join('\n'),
        read: `SELECT id, source_address, source_chain, coin, tick, fiat, value, fee, memo,
                      block_time, effective_at, action_index
                 FROM oracle_prices
                 WHERE source_address = ? AND coin = ? AND tick = ? AND fiat = ? AND effective_at <= ?
                 ORDER BY effective_at DESC, action_index DESC LIMIT 1`,
    },
    // ── remote_token_snapshots (2026-10-14-remote-token-admission.sql) ──────────────
    // Copied from v0.23.2: the insert is what src/hub/hub_db_sync/row_upserts.js
    // mirrorUpsertSql composes for this table (plain INSERT IGNORE, by NAME over the signed
    // columns the local table carries, so an old mirror names no admission column), and the
    // read is the pin presence read src/db/list_share_mirrors/index.js getPinnedRemoteToken
    // sends, which has no clock bound and returns the newest finalized pin.
    remote_token_snapshots: {
        insert: [
            'INSERT IGNORE INTO remote_token_snapshots (snapshot_id, snapshot_block, network, coin, tick, decimals, owner, source_action_index, finalizing_view, validator_signatures, status)',
            ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ].join('\n'),
        read: `SELECT * FROM remote_token_snapshots
             WHERE status = 'finalized' AND network = ? AND coin = ? AND tick = ?
             ORDER BY snapshot_block DESC, source_action_index DESC, snapshot_id DESC
             LIMIT 1`,
    },
};

// The rows the admission-table statements above are driven with: `legacy` is inserted
// BEFORE the migration (the row every deployed mirror already holds, which must read
// NULL in every added column afterwards), `later` is what old code inserts AFTER it
// (naming no admission column, delivered twice so the ODKU / INSERT IGNORE re-delivery
// path is exercised too), and `read` binds the old clock-bound select, which must return
// `expect` rows. Keyed by table so the two drivers below enumerate exactly this set: an
// entry here without an OLD_STATEMENTS twin, or the reverse, fails the unit test that
// pins the two maps to the migration's manifest.
const HASH64 = 'c'.repeat(64);
const ADMISSION_MIRROR_ROWS = {
    attestation_responses: {
        legacy: ['regtest', '1'.repeat(64), 'prov', 'ok', HASH64, 1000, '[]', '[]', null],
        later:  ['regtest', '2'.repeat(64), 'prov', 'ok', HASH64, 1001, '[]', '[]', null],
        read:   ['regtest', 2000, '1'.repeat(64), '2'.repeat(64)], expect: 2,
    },
    cross_chain_matches: {
        legacy: ['m1', 500, 'regtest', 'BTC', 1, '1', 'addrA', 'DOGE', 2, '2', 'addrB', 1000, '[]', 'finalized', null, 0, 0],
        later:  ['m2', 501, 'regtest', 'BTC', 3, '1', 'addrA', 'DOGE', 4, '2', 'addrB', 1001, '[]', 'finalized', null, 0, 0],
        read:   ['regtest', 2000, 'BTC', 'BTC'], expect: 2,
    },
    cross_chain_calls: {
        legacy: ['c1', 'dispatch', 500, 'regtest', 'DOGE', 1, 10, 'BTC', 20, 'ping', '[]', 5000, 1000, '[]', 'finalized', 0],
        later:  ['c2', 'dispatch', 501, 'regtest', 'DOGE', 2, 10, 'BTC', 20, 'ping', '[]', 5000, 1001, '[]', 'finalized', 0],
        read:   ['regtest', 'BTC', 2000], expect: 2,
    },
    bridge_transfers: {
        legacy: ['3'.repeat(64), 500, 'regtest', 'DOGE', 1, 'srcaddr', 'BTC', 'dstaddr', 'XCHAIN', 8, '1.00000000', 1000, '[]', 'finalized', 0],
        later:  ['4'.repeat(64), 501, 'regtest', 'DOGE', 2, 'srcaddr', 'BTC', 'dstaddr', 'XCHAIN', 8, '1.00000000', 1001, '[]', 'finalized', 0],
        read:   ['regtest', 2000, 'BTC'], expect: 2,
    },
    policy_snapshots: {
        legacy: ['5'.repeat(64), 500, 'DOGE', 'PEPE', 1, 400, HASH64, 1000, 'regtest', '[]', 'finalized', 0],
        later:  ['6'.repeat(64), 501, 'DOGE', 'PEPE', 2, 401, HASH64, 1001, 'regtest', '[]', 'finalized', 0],
        read:   ['regtest', 2000], expect: 2,
    },
    price_snapshots: {
        legacy: [1, 'BTC-USD', '100.00000000', 500, 1000, 3, '{}', 'finalized', 0],
        later:  [2, 'BTC-USD', '101.00000000', 501, 1001, 3, '{}', 'finalized', 0],
        read:   ['BTC-USD', 0, 2000], expect: 2,
    },
    oracle_prices: {
        legacy: ['oracle1', 'DOGE', 'DOGE', 'PEPE', 'USD', '0.5', 1000, 1000, 1, 0],
        later:  ['oracle1', 'DOGE', 'DOGE', 'PEPE', 'USD', '0.6', 1001, 1001, 2, 0],
        read:   ['oracle1', 'DOGE', 'PEPE', 'USD', 2000], expect: 1,   // the old read is LIMIT 1
    },
    remote_token_snapshots: {
        legacy: ['7'.repeat(64), 500, 'regtest', 'DOGE', 'PEPE', 8, 'owneraddr', 1, 0, '[]', 'finalized'],
        later:  ['8'.repeat(64), 501, 'regtest', 'DOGE', 'PEPE', 8, 'owneraddr', 2, 0, '[]', 'finalized'],
        read:   ['regtest', 'DOGE', 'PEPE'], expect: 1,   // the old read is LIMIT 1
    },
};

// Seed one legacy row per admission table BEFORE the migration runs, so the
// NULL-on-legacy-rows check afterwards examines a row rather than an empty table.
// Only tables old code can touch: a table the pending set CREATEs has no old shape.
async function seedAdmissionMirrorRows(raw, exercisable){
    const seeded = [];
    for(const t of Object.keys(ADMISSION_MIRROR_ROWS)){
        if(!exercisable.includes(t)) continue;
        await raw(OLD_STATEMENTS[t].insert, ADMISSION_MIRROR_ROWS[t].legacy);
        seeded.push(t);
    }
    return seeded;
}

// AFTER the migration: old code's INSERT, which names no admission column, still lands a
// row; its re-delivery (the same statement again, the ON DUPLICATE KEY / INSERT IGNORE
// path every mirror apply relies on) is still accepted; and its clock-bound read still
// returns both the legacy and the later row. Every table in ADMISSION_MIRROR_ROWS that
// old code can touch is driven here, so a listed statement is an executed statement.
async function exerciseAdmissionMirrorRows(raw, exercisable){
    const notes = [];
    for(const t of Object.keys(ADMISSION_MIRROR_ROWS)){
        if(!exercisable.includes(t)) continue;
        const S = OLD_STATEMENTS[t], R = ADMISSION_MIRROR_ROWS[t];
        await raw(S.insert, R.later);
        await raw(S.insert, R.later);
        const rows = await raw(S.read, R.read);
        if(rows.length !== R.expect)
            throw new Error(t + ': the old clock-bound read returned ' + rows.length + ' row(s), expected ' + R.expect);
        notes.push(t + ': old insert, re-delivery and clock-bound read all OK');
    }
    return notes;
}

// The COINPay obligation table the old expiry reads join, built at the old ref beside the
// affected tables.
const COINPAY_READ_TABLES = ['coinpay_obligations'];

// Seed two obligations BEFORE the migration, each with one pending status row, so the
// index changes meet existing data. Obligation 11 expires at 100, obligation 12 at 200.
async function seedCoinpayStatuses(raw, exercisable){
    if(!exercisable.includes('coinpay_statuses')) return;
    for(const status of ['pending_coinpay', 'fulfilled'])
        await raw('INSERT INTO index_statuses (status) VALUES (?)', [status]);
    const pending = await coinpayStatusId(raw, 'pending_coinpay');
    for(const [action, expiration] of [[11, 100], [12, 200]]){
        await raw(`INSERT INTO coinpay_obligations
                       (action_index, payer_address_id, payee_address_id, coin_id, coin_amount, expiration, block_index)
                   VALUES (?, 1, 2, 1, '1.00000000', ?, 500)`, [action, expiration]);
        await raw(OLD_STATEMENTS.coinpay_statuses.insert, [pending, action, action]);
    }
}

async function coinpayStatusId(raw, status){
    return Number((await raw('SELECT id FROM index_statuses WHERE status=?', [status]))[0].id);
}

// AFTER the migration: the old writer still inserts, finds and rewrites a status row, and
// both old expiry reads still return exactly the obligations whose LATEST status is pending.
async function exerciseCoinpayStatuses(raw, exercisable){
    if(!exercisable.includes('coinpay_statuses')) return [];
    const S = OLD_STATEMENTS.coinpay_statuses;
    const due = async (sql, time) => (await raw(sql, [time])).map(r => Number(r.action_index)).join(',');
    const expect = async (sql, time, want, what) => {
        const got = await due(sql, time);
        if(got !== want) throw new Error('coinpay_statuses ' + what + ' returned [' + got + '], expected [' + want + ']');
    };
    const pending   = await coinpayStatusId(raw, 'pending_coinpay');
    const fulfilled = await coinpayStatusId(raw, 'fulfilled');
    await expect(S.expired,   200, '11',    'expiry read before a later status');
    await expect(S.expiredAt, 200, '11,12', 'at-expiration read before a later status');
    await raw(S.insert, [fulfilled, 21, 11]);
    if((await raw(S.exists, [21, 11])).length !== 1) throw new Error('coinpay_statuses exists-check broke');
    await expect(S.expiredAt, 200, '12',    'at-expiration read after obligation 11 is fulfilled');
    await raw(S.update, [pending, 21, 11]);
    await expect(S.expiredAt, 200, '11,12', 'at-expiration read after the status row is rewritten');
    return ['coinpay_statuses: old insert, exists, update and both expiry reads all OK'];
}

// The tables the boot-time `assert*TablesPresent` startup assertions require, read from
// the assertions themselves (each declares its list as a `const REQUIRED = [...]`), so a
// table added to an assertion is picked up here without a second list to keep in step.
// Throws when an assertion carries no readable list: a silent empty answer would leave the
// gate building nothing and failing at runMigrations only on the day that table is needed.
function startupRequiredTables(){
    const out = new Set();
    for(const name of Object.getOwnPropertyNames(Database.prototype).filter(n => /^assert.*TablesPresent$/.test(n))){
        const m = /const\s+REQUIRED\s*=\s*\[([^\]]*)\]/.exec(Database.prototype[name].toString());
        const tables = m ? [...m[1].matchAll(/['"]([a-z_][a-z0-9_]*)['"]/gi)].map(x => x[1].toLowerCase()) : [];
        if(!tables.length) throw new Error(name + ' declares no readable REQUIRED table list; startupRequiredTables must be taught to read it.');
        for(const t of tables) out.add(t);
    }
    return [...out].sort();
}

// Build every startup-required table the old-ref step did not create, through the
// product's own createTable (src/sql of this tree), which is what the real boot does for a
// missing table in verifyTables. A table the pending set CREATEs is left to the migration.
async function buildStartupRequiredTables(db, raw, dbName, skip){
    const want = startupRequiredTables().filter(t => !skip.has(t));
    if(!want.length) return [];
    const live = new Set((await raw(
        `SELECT TABLE_NAME AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${want.map(() => '?').join(', ')})`,
        [dbName, ...want])).map(r => String(r.n).toLowerCase()));
    const built = [];
    for(const t of want){
        if(live.has(t)) continue;
        await db.createTable(t + '.sql');
        built.push(t);
    }
    return built;
}

function git(...args){
    return execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

// Use the PRODUCT's comment stripper, not a second implementation. A local regex
// here got this wrong twice over: stripping only whole comment lines split a
// CREATE TABLE in half on a semicolon inside a trailing column comment
// ("state_root; NULL pre flag-day"), and even the fixed regex was not
// quote-aware, so a `--` inside a quoted DDL string would be eaten. The version
// in db/index.js handles both, and its comment names the exact hazard ("so a ';'
// appearing inside comment prose is never mistaken for a statement terminator").
const stripSqlLineComments = Database.prototype.stripSqlLineComments;

function statements(sql){
    return stripSqlLineComments(sql).split(';').map(s => s.trim()).filter(s => s.length > 0);
}

// Tables a migration file touches, split two ways because the two need different
// treatment:
//
//   written    - altered, indexed or written by the migration. These drive the
//                OLD_STATEMENTS requirement and the assertions.
//   referenced - only READ by it. A data-backfill joins tables it never writes
//                (2026-07-26-tokens-backfill-lock-mint-supply reads `issues`), and
//                those must merely EXIST or the migration dies with errno 1146. They
//                are deliberately NOT in `written`: exercising old statements against
//                a table the migration only reads would prove nothing.
//
// Coarse on purpose: over-reporting into `written` costs a loud missing-statement
// failure, while under-reporting would skip the statements that matter.
function tablesTouched(sql){
    const body       = stripSqlLineComments(sql);
    const written    = new Set();
    const referenced = new Set();
    for(const m of body.matchAll(/\b(?:ALTER\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX[\s\S]*?\bON|INSERT\s+INTO|UPDATE|DROP\s+TABLE(?:\s+IF\s+EXISTS)?|CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+`?([a-z_][a-z0-9_]*)`?/gi))
        written.add(m[1].toLowerCase());
    // The fence migration builds its DDL as strings inside SET @var = (SELECT IF(...)),
    // so the table name only ever appears inside a quoted literal.
    for(const m of body.matchAll(/TABLE_NAME\s*=\s*'([a-z_][a-z0-9_]*)'/gi))
        written.add(m[1].toLowerCase());
    for(const m of body.matchAll(/\b(?:FROM|JOIN)\s+`?([a-z_][a-z0-9_]*)`?/gi)){
        const t = m[1].toLowerCase();
        if(t !== 'information_schema' && t !== 'dual' && !written.has(t)) referenced.add(t);
    }
    return { written: [...written], referenced: [...referenced] };
}

// Every ADD COLUMN IF NOT EXISTS clause of every ALTER in a migration body, as
// { table, col, tail }. Clauses are split on the `, ADD COLUMN` boundary rather than
// on commas, because a column type can carry one (ENUM('pass','always')). The earlier
// single regex took only the FIRST clause of a multi-clause ALTER and ran its tail to
// the semicolon, so the second and third columns of a three-column ALTER were never
// measured on legacy rows.
function addedColumns(body){
    const out = [];
    for(const m of stripSqlLineComments(body).matchAll(/ALTER\s+TABLE\s+`?([a-z_][a-z0-9_]*)`?([^;]*)/gi)){
        const table = m[1].toLowerCase();
        for(const clause of m[2].split(/,\s*(?=ADD\s+COLUMN)/i)){
            const c = /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+`?([a-z_][a-z0-9_]*)`?([\s\S]*)/i.exec(clause);
            if(c) out.push({ table, col: c[1].toLowerCase(), tail: c[2] });
        }
    }
    return out;
}

const results = [];
async function check(name, fn){
    try { results.push({ ok: true, name, detail: (await fn()) || '' }); }
    catch(e){ results.push({ ok: false, name, detail: (e && e.message) || String(e) }); }
}

async function main(){
    requireVenueEnv();
    const cfg = config.getConfig();
    const db  = new Database(process.env.DB_HOST, process.env.DB_PORT, DB_NAME,
                             process.env.DB_USER, process.env.DB_PASS,
                             { config: cfg, util: new Utility(cfg) });

    // db.doQuery swallows a query error into [] outside a transaction, which would
    // make this harness report success on statements that never ran. Everything here
    // goes through a raw connection so a failure throws.
    const raw = async (sql, args) => {
        const conn = await db.getConnection();
        try { return await conn.query(sql, args); }
        finally { await conn.release(); }
    };

    const mode = await raw('SELECT @@SESSION.sql_mode AS s');
    console.log('sql_mode: ' + mode[0].s);
    await check('the run is under STRICT_TRANS_TABLES, so a NOT NULL DEFAULT check means something', async () => {
        if(!/STRICT_TRANS_TABLES/.test(String(mode[0].s)))
            throw new Error('session sql_mode is not strict: ' + mode[0].s);
        return String(mode[0].s);
    });

    // ── Which migrations are pending against OLD_REF, and what do they touch ──────
    const oldFiles = git('ls-tree', '--name-only', OLD_REF + ':src/sql/migrations')
                        .split('\n').map(s => s.trim()).filter(s => s.endsWith('.sql'));
    const nowFiles = fs.readdirSync(path.join(REPO, 'src/sql/migrations'))
                       .filter(f => f.endsWith('.sql')).sort();
    const pending  = nowFiles.filter(f => !oldFiles.includes(f));
    if(!pending.length){
        console.log('nothing pending against ' + OLD_REF + ': the ref already carries every migration.');
        process.exit(0);
    }
    console.log('pending against ' + OLD_REF + ': ' + pending.join(', '));

    const parsed     = pending.map(f => tablesTouched(fs.readFileSync(path.join(REPO, 'src/sql/migrations', f), 'utf8')));
    const affected   = [...new Set(parsed.flatMap(p => p.written))].sort();
    const referenced = [...new Set(parsed.flatMap(p => p.referenced))].filter(t => !affected.includes(t)).sort();
    console.log('tables written: ' + affected.join(', '));
    if(referenced.length) console.log('tables only read (built so the migration can run): ' + referenced.join(', '));

    // A table the pending set CREATES is exempt, and getting this wrong was a real bug:
    // the guard demanded old statements for `escrow_leaf_journal`, a table introduced by
    // one of the pending migrations. Old code cannot reference a table that does not
    // exist at its ref, so the requirement was unsatisfiable and failed the gate for the
    // one class of migration that is trivially old-code-safe. Tables the pending set
    // ALTERs still need statements: those old code does touch.
    const created = new Set();
    for(const f of pending){
        const body = stripSqlLineComments(fs.readFileSync(path.join(REPO, 'src/sql/migrations', f), 'utf8'));
        for(const m of body.matchAll(/CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+`?([a-z_][a-z0-9_]*)`?/gi))
            created.add(m[1].toLowerCase());
    }
    const mustExercise = affected.filter(t => !created.has(t));
    if(created.size) console.log('created by the pending set (exempt): ' + [...created].join(', '));

    await check('every affected table old code can touch has an OLD_STATEMENTS entry', async () => {
        const missing = mustExercise.filter(t => !OLD_STATEMENTS[t]);
        if(missing.length)
            throw new Error('no old statements recorded for: ' + missing.join(', ') +
                            '. Add them from `git show ' + OLD_REF + ':src/**` rather than ' +
                            'letting this run pass over a table nobody wrote statements for.');
        return mustExercise.join(', ') + (created.size ? '  (exempt, created here: ' + [...created].join(', ') + ')' : '');
    });

    // ── Build the affected tables AT THE OLD REF ─────────────────────────────────
    // index_statuses first and always: the status join is how "active" is resolved
    // for several of these tables, so a run without it fails on the join, not on
    // anything the migration did.
    const readTables = mustExercise.includes('coinpay_statuses')
        ? COINPAY_READ_TABLES.filter(t => !affected.includes(t) && !referenced.includes(t)) : [];
    for(const f of ['index_statuses', ...affected, ...referenced, ...readTables].map(t => t + '.sql')){
        let ddl;
        try { ddl = git('show', OLD_REF + ':src/sql/' + f); }
        catch(e){ console.log('  (no ' + f + ' at ' + OLD_REF + ', skipping)'); continue; }
        for(const s of statements(ddl)) await raw(s);
        console.log('  built ' + f + ' @ ' + OLD_REF);
    }

    await check('the starting schema really is the OLD one, so the rest measures the right delta', async () => {
        // One placeholder per table. A single `IN (?)` bound to a joined string matches
        // NOTHING, which made this check pass over an empty result set: green because it
        // examined nothing, the exact false-green shape this whole gate is about.
        const cols = await raw(
            `SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${affected.map(() => '?').join(', ')})`,
            [DB_NAME, ...affected]);
        if(!cols.length) throw new Error('read no columns for ' + affected.join(', ') + '; the tables were not built');
        const before = {};
        for(const c of cols) (before[c.TABLE_NAME] = before[c.TABLE_NAME] || []).push(c.COLUMN_NAME);
        // Assert positively: each pending ALTER's target column must be ABSENT now from the
        // table that ALTER names. The same column name on another affected table is not the
        // delta (price_snapshots already carries admit_block_btc when remote_token_snapshots
        // gains it).
        for(const f of pending){
            const body = fs.readFileSync(path.join(REPO, 'src/sql/migrations', f), 'utf8');
            for(const { table, col } of addedColumns(body)){
                const have = before[table] || before[Object.keys(before).find(t => t.toLowerCase() === table)] || [];
                if(have.map(c => c.toLowerCase()).includes(col))
                    throw new Error(table + ' already has ' + col + ' before migrating');
            }
        }
        return Object.entries(before).map(([t, c]) => t + '(' + c.length + ' cols)').join(' ');
    });

    // ── Populate, so the migrations meet existing data ───────────────────────────
    await raw(`INSERT INTO index_statuses (status) VALUES ('valid')`);
    const validId = Number((await raw(`SELECT id FROM index_statuses WHERE status='valid' LIMIT 1`))[0].id);
    const KH = 'a'.repeat(64);
    if(OLD_STATEMENTS.gated_files && affected.includes('gated_files')){
        await raw(OLD_STATEMENTS.gated_files.insert, [1001, 'PEPECREATURE', 1, KH, validId, Buffer.from('ciphertext-1')]);
        await raw(OLD_STATEMENTS.gated_files.insert, [1002, 'PEPECREATURE', 1, KH, validId, Buffer.from('ciphertext-2')]);
    }
    if(OLD_STATEMENTS.state_checkpoints && affected.includes('state_checkpoints'))
        await raw(OLD_STATEMENTS.state_checkpoints.insert,
                  ['BTC', 'regtest', 500, 'h', 'l', 'a', 'c', 900000, 900000]);
    const H64 = 'c'.repeat(64);
    if(OLD_STATEMENTS.anchor_actions && affected.includes('anchor_actions'))
        await raw(OLD_STATEMENTS.anchor_actions.insert,
                  [1, 'BTC', 'regtest', 500, H64, H64, H64, H64, 900000, 900000,
                   null, null, null, null, 0, 1, 'deadbeef', 1, null, 'Zm9v', '[]',
                   null, null, validId, 700, 5001]);
    const ROOT = 'b'.repeat(64);
    if(OLD_STATEMENTS.state_tree_roots && affected.includes('state_tree_roots'))
        await raw(OLD_STATEMENTS.state_tree_roots.insert,
                  ['BTC', 'regtest', 500, ROOT, ROOT, ROOT, ROOT]);
    // The mirror-admission tables: one legacy row each, so the migrated columns are
    // measured NULL on a row that exists rather than vacuously on an empty table.
    const seededAdmission = await seedAdmissionMirrorRows(raw, mustExercise);
    if(seededAdmission.length) console.log('seeded a legacy row in: ' + seededAdmission.join(', '));

    await seedCoinpayStatuses(raw, mustExercise);

    // The tables runMigrations' closing startup assertions require (bridge and shared-list
    // tables): not every one exists at every old ref, and the assertions run after the
    // migrations, so the gate builds the missing ones the way the real boot does.
    const startupBuilt = await buildStartupRequiredTables(db, raw, DB_NAME, new Set([...created, ...affected, ...referenced]));
    if(startupBuilt.length) console.log('built for the startup assertions (product createTable): ' + startupBuilt.join(', '));

    // ── Seed the ledger as the deployed host's really looks ──────────────────────
    {
        const conn = await db.getConnection();
        // The product's own ledger DDL, not a copy: a hand-written copy omitted the
        // `mode` column and the migrator then failed on its own bookkeeping insert.
        try { await db.ensureMigrationsLedger(conn); }
        finally { await conn.release(); }
    }
    for(const f of oldFiles){
        const body = git('show', OLD_REF + ':src/sql/migrations/' + f);
        await raw('INSERT INTO schema_migrations (name, checksum, mode, applied_at) VALUES (?, ?, ?, NOW())',
                  [f, crypto.createHash('sha256').update(body).digest('hex'),
                   /mode=auto/.test(body) ? 'auto' : 'manual']);
    }
    console.log('ledger seeded with ' + oldFiles.length + ' already-applied migrations');

    // ── The operation under test ─────────────────────────────────────────────────
    const res = await db.runMigrations({ includeManual: true });
    if(res.lockSkipped) throw new Error('migrator skipped on the advisory lock; nothing was examined');

    await check('the migrator applied exactly the set pending against ' + OLD_REF, async () => {
        const applied = (res.applied || []).map(a => (typeof a === 'string' ? a : a.name || a.file)).sort();
        if(JSON.stringify(applied) !== JSON.stringify(pending.slice().sort()))
            throw new Error('applied ' + JSON.stringify(applied) + ', pending was ' + JSON.stringify(pending));
        return applied.join(', ');
    });

    await check('added columns are additive: pre-existing rows survive on their declared defaults', async () => {
        const notes = [];
        for(const f of pending){
            const body = fs.readFileSync(path.join(REPO, 'src/sql/migrations', f), 'utf8');
            for(const { table, col, tail } of addedColumns(body)){
                const rows = await raw('SELECT `' + col + '` AS v FROM `' + table + '`');
                if(!rows.length) continue;
                const wantNull = /\bNULL\b/i.test(tail) && !/NOT\s+NULL/i.test(tail);
                // Quoted OR bare: a numeric default is written unquoted (`DEFAULT 0`), and
                // reading only the quoted form left every integer column's default
                // unasserted - the note then printed `=undefined` and the case passed over
                // exactly the claim it exists to make.
                const dflt     = (tail.match(/DEFAULT\s+'([^']*)'/i) ||
                                  tail.match(/DEFAULT\s+(-?\d+(?:\.\d+)?)\b/i) || [])[1];
                for(const r of rows){
                    if(wantNull && r.v !== null)
                        throw new Error(table + '.' + col + ' should be NULL on legacy rows, saw ' + JSON.stringify(r.v));
                    // Compared as strings: a numeric column comes back as a number while the
                    // declared default is parsed out of the DDL text.
                    if(dflt !== undefined && String(r.v) !== String(dflt))
                        throw new Error(table + '.' + col + ' should be the declared default ' +
                                        JSON.stringify(dflt) + ' on legacy rows, saw ' + JSON.stringify(r.v));
                }
                notes.push(table + '.' + col + '=' + (wantNull ? 'NULL' : JSON.stringify(dflt)) +
                           ' on ' + rows.length + ' legacy row(s)');
            }
        }
        return notes.length ? notes.join('; ') : 'no ADD COLUMN in the pending set';
    });

    await check('OLD statements still work against the migrated schema', async () => {
        const notes = [];
        if(affected.includes('gated_files')){
            const S = OLD_STATEMENTS.gated_files;
            // The insert names no new column, so a NOT NULL addition has to carry a
            // usable DEFAULT or this throws under strict mode.
            await raw(S.insert, [1003, 'PEPECREATURE', 1, KH, validId, Buffer.from('ciphertext-3')]);
            await raw(S.update, ['PEPECREATURE', 1, KH, validId, Buffer.from('ciphertext-1b'), 1001]);
            if((await raw(S.exists, [1001])).length !== 1) throw new Error('gated_files exists-check broke');
            if((await raw(S.rawFetch, [1001]))[0].raw_data == null) throw new Error('gated_files raw fetch broke');
            const kh = await raw(S.activeHashes, ['PEPECREATURE']);
            if(kh.length !== 1) throw new Error('gated_files active-hash query returned ' + kh.length + ' rows');
            notes.push('gated_files: insert/update/exists/raw/active-hashes all OK');
        }
        if(affected.includes('state_checkpoints')){
            // One checkpoint per seq is what old code writes in normal operation. It
            // must still be accepted, because an aborted rollout resumes old code against this
            // schema after the fence has been applied at the rollout's halt step.
            await raw(OLD_STATEMENTS.state_checkpoints.insert,
                      ['BTC', 'regtest', 501, 'h2', 'l2', 'a2', 'c2', 900001, 900001]);
            notes.push('state_checkpoints: one row per seq still accepted (abort path writes normally)');
        }
        if(affected.includes('anchor_actions')){
            const S = OLD_STATEMENTS.anchor_actions;
            // The INSERT names no section_index, so the added NOT NULL column has to carry a
            // usable DEFAULT or this throws under strict mode - which is the whole
            // old-code-compatibility claim for the ANCHOR v7 primary-key change.
            await raw(S.insert, [1, 'BTC', 'regtest', 501, H64, H64, H64, H64, 900001, 900001,
                                 null, null, null, null, 1, 1, 'deadbeef', 1, null, 'Zm9v', '[]',
                                 null, null, validId, 701, 5002]);
            // The old UPDATE keys on action_index ALONE. Under the widened
            // (action_index, section_index) key it must still find and rewrite the row an
            // old writer inserted, which it does because that row is at section 0.
            await raw(S.update, [1, 'BTC', 'regtest', 501, H64, H64, H64, H64, 900001, 900001,
                                 null, null, null, null, 1, 2, 'deadbeef', 1, null, 'Zm9v', '[]',
                                 null, null, validId, 701, 5002]);
            if((await raw(S.exists, [5001])).length !== 1) throw new Error('anchor_actions exists-check broke');
            const seq = await raw(S.maxSeq, ['BTC', 'regtest']);
            if(!seq.length || Number(seq[0].max_seq) !== 900001)
                throw new Error('anchor_actions replay-watermark read broke: ' + JSON.stringify(seq));
            const sect = await raw('SELECT DISTINCT section_index AS s FROM anchor_actions');
            if(sect.length !== 1 || Number(sect[0].s) !== 0)
                throw new Error('an old writer\'s rows must all land at section 0, saw ' + JSON.stringify(sect));
            const digests = await raw('SELECT body_sha256 FROM anchor_actions');
            if(digests.some(row => row.body_sha256 !== null))
                throw new Error('old archive writers must leave body_sha256 NULL');
            notes.push('anchor_actions: old insert/update/exists/max-seq all OK, every old row at section 0 with NULL body_sha256');
        }
        if(affected.includes('state_tree_roots')){
            const S = OLD_STATEMENTS.state_tree_roots;
            // Names seven columns and none of the added ones, so an added NOT NULL column
            // without a default would break the commitment write path on every block.
            await raw(S.insert, ['BTC', 'regtest', 501, ROOT, ROOT, ROOT, ROOT]);
            await raw(S.insert, ['BTC', 'regtest', 501, ROOT, ROOT, ROOT, ROOT]);   // the ON DUPLICATE path too
            const prior = await raw(S.priorRoot, ['BTC', 'regtest', 500]);
            if(!prior.length) throw new Error('state_tree_roots prior-root lookup returned nothing');
            notes.push('state_tree_roots: insert, ON DUPLICATE KEY UPDATE and prior-root lookup all OK');
        }
        // The seven mirror-admission tables, driven from one table so none is skipped.
        notes.push(...await exerciseAdmissionMirrorRows(raw, mustExercise));
        notes.push(...await exerciseCoinpayStatuses(raw, mustExercise));
        return notes.join('; ');
    });

    await check('a tightened unique key still rejects what it exists to reject', async () => {
        if(!affected.includes('state_checkpoints')) return 'no tightened key in the pending set';
        const idx = [...new Set((await raw(
            `SELECT DISTINCT INDEX_NAME FROM information_schema.STATISTICS
              WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'state_checkpoints'`, [DB_NAME]))
            .map(i => i.INDEX_NAME))];
        if(idx.includes('uq_chain_block_seq')) throw new Error('the old wide key survived: ' + idx.join(','));
        if(!idx.includes('uq_chain_seq'))      throw new Error('the tightened key is absent: ' + idx.join(','));
        try {
            // Same seq, different block_index: the split-brain row the old wide key admitted.
            await raw(OLD_STATEMENTS.state_checkpoints.insert,
                      ['BTC', 'regtest', 999, 'h3', 'l3', 'a3', 'c3', 900001, 900001]);
        } catch(e){
            if(/Duplicate entry/i.test(e.message)) return idx.join(',') + '; split-brain row rejected';
            throw e;
        }
        throw new Error('the split-brain row was ADMITTED, so the fence is inert');
    });

    await check('every applied migration is idempotent: a second run applies nothing', async () => {
        const again = await db.runMigrations({ includeManual: true });
        if((again.applied || []).length !== 0)
            throw new Error('re-run applied ' + again.applied.length + ' migration(s)');
        return 'applied 0 on re-run';
    });

    console.log('');
    let failed = 0;
    for(const r of results){
        console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name);
        if(r.detail) console.log('        ' + r.detail);
        if(!r.ok) failed++;
    }
    console.log('\n' + (results.length - failed) + '/' + results.length + ' checks passed');
    process.exit(failed === 0 ? 0 : 1);
}

if(require.main === module)
    main().catch(e => { console.error('HARNESS ERROR: ' + ((e && e.stack) || e)); process.exit(2); });

// For the unit test that pins the admission-table statements to the migration's
// manifest and drives the two loops above with a recording connection.
module.exports = { startupRequiredTables, buildStartupRequiredTables, OLD_STATEMENTS, ADMISSION_MIRROR_ROWS, addedColumns, seedAdmissionMirrorRows, exerciseAdmissionMirrorRows };
