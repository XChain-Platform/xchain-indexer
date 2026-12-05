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
 * Indexer-only registry rows, part 6, registered in order after gates_5.js.
 * Append new rows here while the file remains within the size limit.
 *
 ********************************************************************/

'use strict';

const { addGate, UNARMED, UNPINNED } = require('./shared_rows.js');

// reassemble_chunk_parent_status_activation
// Height on the completing continuation chunk's DOGE block_index. From it chunk-side archive reassembly runs only when its parent head has the same valid or gated-unverified status the head-side path admits. Below it the continuation's own status remains the only status guard. Unarmed on mainnet, armed on testnet at the row's heights. The regtest entry is UNPINNED: a venue arms it with XC_REASSEMBLE_CHUNK_PARENT_STATUS_REGTEST_ACTIVATION (shared_rows.js).
addGate('reassemble_chunk_parent_status_activation.REASSEMBLE_CHUNK_PARENT_STATUS_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157073,
    'LTC:testnet': 4928460,
    'DOGE:testnet': 68009330,
    testnet: 68009330,
    regtest: UNPINNED,   // ARMS by XC_REASSEMBLE_CHUNK_PARENT_STATUS_REGTEST_ACTIVATION at read
});

// unstake_delegated_row_journal_activation
// Height on the processing chain's own block_index. From it a contract UNSTAKE under a delegated key journals its rows so a delegation revert restores the original key. Unarmed on mainnet, armed on testnet per chain at the row's heights with the bare testnet entry UNARMED, and on regtest armed by XC_UNSTAKE_DELEGATED_ROW_JOURNAL_REGTEST_ACTIVATION (shared_rows.js).
addGate('unstake_delegated_row_journal_activation.UNSTAKE_DELEGATED_ROW_JOURNAL_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157073,
    'LTC:testnet': 4928460,
    'DOGE:testnet': 68009330,
    testnet: UNARMED,
    regtest: UNPINNED,   // ARMS by XC_UNSTAKE_DELEGATED_ROW_JOURNAL_REGTEST_ACTIVATION at read
});

// anchor_checkpoint_seq_bind_activation
// From its ANCHOR DOGE height each sequence equals its canonical safe-integer snapshot block. Unarmed on mainnet, armed on testnet per chain at the row's heights with the bare testnet entry UNARMED, and on regtest armed by XC_ANCHOR_CHECKPOINT_SEQ_BIND_REGTEST_ACTIVATION (shared_rows.js).
addGate('anchor_checkpoint_seq_bind_activation.ANCHOR_CHECKPOINT_SEQ_BIND_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157073,
    'LTC:testnet': 4928460,
    'DOGE:testnet': 68009330,
    testnet: UNARMED,
    regtest: UNPINNED,   // ARMS by XC_ANCHOR_CHECKPOINT_SEQ_BIND_REGTEST_ACTIVATION at read
});

// active_stake_collation_activation
// Height on the reading chain's own block_index. From it validator-set reads pin the binary collation. Below it they use the legacy collation. Unarmed on mainnet, armed on testnet per chain at the row's heights, and active from genesis on regtest with no venue arming overlay.
addGate('active_stake_collation_activation.ACTIVE_STAKE_COLLATION_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157073,
    'LTC:testnet': 4928460,
    'DOGE:testnet': 68009330,
    testnet: UNARMED,
    regtest: 0,
});

// Copies a response's BATCH_POSITION into its callback EXECUTE context.
addGate('attest_callback_batch_position_activation.ATTEST_CALLBACK_BATCH_POSITION_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157073,
    'LTC:testnet': 4928460,
    'DOGE:testnet': 68009330,
    testnet: UNARMED,
    regtest: 0,
});

// airdrop_native_fee_tally_activation
// Height on the processing chain's own block_index. From it a non-BATCH multi-leg AIRDROP pays native fees from one action tally, and a fee probe quotes the summed fee without drawing it. Below it each leg reads the output independently. Unarmed on mainnet, armed on testnet per chain at the row's heights, and active from genesis on regtest.
addGate('airdrop_native_fee_tally_activation.AIRDROP_NATIVE_FEE_TALLY_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157073,
    'LTC:testnet': 4928460,
    'DOGE:testnet': 68009330,
    testnet: UNARMED,
    regtest: 0,
});

// capability_snapshot_proof_activation
// Height on the mirrored row's BTC snapshot_block. From it mirror-resolved capability rows require a checkpoint proof. Below it they apply as before.
// Read with coin BTC on every chain, so the BTC:testnet entry arms TLTC and TDOGE too; the bare testnet entry stays UNARMED so their boot gate records do not move.
// v0.28.1 moves BTC:testnet from the v0.28.0 cut tip (162658) to 162900, above the TBTC applied tip, because boot
// replay refuses a gate moved at or below the tip and a TBTC genesis rebuild cannot reach tip (replay forks at 150698).
// TLTC and TDOGE enforced 162658 from their v0.28.0 boot and held or refused no row in the moved window.
addGate('capability_snapshot_proof_activation.CAPABILITY_SNAPSHOT_PROOF_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 162900,
    testnet: UNARMED,
    regtest: 0,
});

// bridge_escrow_anchor_match_activation
// Height on the settling (destination) chain's own block_index. From it the escrow cross-check
// selects and binds a DOGE- or LTC-origin checkpoint by its BTC snapshot_block, the axis the
// transfer row's snapshot_block lives on, instead of comparing that BTC height to the origin
// chain's block_index. BTC-origin selection is unchanged at every height. Must be armed on a
// network at or before TOKEN_BRIDGE_ACTIVATION there, or no DOGE- or LTC-origin lock settles.
addGate('bridge_escrow_anchor_match_activation.BRIDGE_ESCROW_ANCHOR_MATCH_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157235,
    'LTC:testnet': 4930600,
    'DOGE:testnet': 68012800,
    testnet: UNARMED,
    regtest: 0,
});

// batch_airdrop_leg_weight_activation
// Height on the processing chain's own block_index. From it a BATCH AIRDROP sub-command carries
// the AIRDROP table weight for each leg read from its wire, with a minimum of one. Below it the
// sub-command carries the flat table weight. Unarmed on mainnet, armed on testnet per chain at the
// row's heights with the bare testnet entry UNARMED, and active from genesis on regtest.
addGate('batch_airdrop_leg_weight_activation.BATCH_AIRDROP_LEG_WEIGHT_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157295,
    'LTC:testnet': 4930117,
    'DOGE:testnet': 68015000,
    testnet: UNARMED,
    regtest: 0,
});

// Height on the archive head's DOGE block_index. From it author-scoped chunk
// reads ignore orphan rows whose declared total_chunks differs from that head.
addGate('archive_orphan_geometry_activation.ARCHIVE_ORPHAN_GEOMETRY_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157073,
    'LTC:testnet': 4928460,
    'DOGE:testnet': 68009330,
    testnet: 68009330,
    regtest: 0,
});

// Height on the processing chain's own block_index. Registers the BRIDGE_CHECKPOINT_V3 section
// activation. Unarmed on mainnet, armed on testnet per chain at the row's heights with the bare
// testnet entry UNARMED, and active from genesis on regtest.
addGate('bridge_checkpoint_v3_section_activation.BRIDGE_CHECKPOINT_V3_SECTION_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157295,
    'LTC:testnet': 4930117,
    'DOGE:testnet': 68015000,
    testnet: UNARMED,
    regtest: 0,
});

// tick_cache_null_prototype_activation
// Height on the processing chain's own block_index. From it AIRDROP, SEND and DESTROY keep their per-action TICK cache on a null-prototype object, so a TICK spelled like an Object.prototype member (constructor, __proto__) reads as unknown. Below it the cache is a plain object as before. Unarmed on mainnet, armed on testnet per chain at the row's heights with the bare testnet entry UNARMED, and active from genesis on regtest.
addGate('tick_cache_null_prototype_activation.TICK_CACHE_NULL_PROTOTYPE_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157295,
    'LTC:testnet': 4930117,
    'DOGE:testnet': 68015000,
    testnet: UNARMED,
    regtest: 0,
});

// airdrop_native_fee_tally_rollback_activation
// Height on the processing chain's own block_index. From it a multi-leg AIRDROP leg that fails its native coin fee check takes its fee and gas back out of the action tally, so the tally covers only the valid legs. Below it a failed leg's fee and gas stay in the tally. Kept apart from airdrop_native_fee_tally_activation, which arms earlier on testnet, so blocks between the rows' per-chain heights use the tally without this rollback. Unarmed on mainnet, armed on testnet per chain at the row's heights with the bare testnet entry UNARMED, and active from genesis on regtest.
addGate('airdrop_native_fee_tally_rollback_activation.AIRDROP_NATIVE_FEE_TALLY_ROLLBACK_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157295,
    'LTC:testnet': 4930117,
    'DOGE:testnet': 68015000,
    testnet: UNARMED,
    regtest: 0,
});

// guard_emitted_host_discriminator_activation
// Height on the processing chain's own block_index. From it a controller guard roots each guarded
// emitted host's emission subtree at its own request_id discriminator, so two guarded emitted hosts
// under one root derive distinct request_ids. Below it those ids are derived as before. Unarmed on
// mainnet, armed on testnet per chain at the row's heights with the bare testnet entry UNARMED, and
// active from genesis on regtest.
addGate('guard_emitted_host_discriminator_activation.GUARD_EMITTED_HOST_DISCRIMINATOR_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157295,
    'LTC:testnet': 4930117,
    'DOGE:testnet': 68015000,
    testnet: UNARMED,
    regtest: 0,
});

// archive_v1_reissue_refusal_activation
// Height on the processing chain's own block_index. From it a FORMAT 1 archive head that re-uses
// its author's MATCH_BATCH_SEQ with a different BATCH_CRC32 or MATCH_COUNT is refused with the
// re-issue retry reason, as the v3 fold already is. Below it a v1 head has no same-author re-issue
// refusal. Unarmed on mainnet, armed on testnet per chain at the row's heights with the bare
// testnet entry UNARMED, and active from genesis on regtest.
addGate('archive_v1_reissue_refusal_activation.ARCHIVE_V1_REISSUE_REFUSAL_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 157295,
    'LTC:testnet': 4930117,
    'DOGE:testnet': 68015000,
    testnet: UNARMED,
    regtest: 0,
});

// same_token_offer_refusal_activation
// Height on the processing chain's own block_index. From it same-chain ORDER and SWAP
// creates whose resolved GIVE and GET tick ids are equal are refused, and the local match
// handlers skip pre-activation offers with that shape before settlement. Below it creation
// and matching replay as before. Unarmed on mainnet and testnet with no per-chain testnet
// keys; the end-of-week cut adds BTC:testnet, LTC:testnet and DOGE:testnet heights. Active
// from genesis on regtest.
addGate('same_token_offer_refusal_activation.SAME_TOKEN_OFFER_REFUSAL_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 158557,
    'LTC:testnet': 4949697,
    'DOGE:testnet': 68035864,
    testnet: UNARMED,
    regtest: 0,
});

addGate('protocol/constants.MULTIPART_FILE_MAX_PARTS', 'constant', 65535);
addGate('protocol/constants.MULTIPART_FILE_MAX_BYTES', 'constant', 262140000000);

// 1.0.0 testnet heights, sized 2026-12-05 01:37Z from tips BTC 164858, LTC 5106044, DOGE 68136992:
// a 16 h roll at the fastest measured rate (348, 3.2 and 10.4 s per block) plus 6 h at the typical rate,
// BTC at least 72 blocks past the projected roll-end tip. Mainnet runs every row below from genesis.

// Preserve the pre-BRIDGED bytes through the BTC window; LTC and DOGE testnet open no legacy window.
addGate('vm_token_info_legacy_window.VM_TOKEN_INFO_LEGACY_WINDOW_END', 'height', {
    mainnet: 0,
    'BTC:testnet': 152738,
    'LTC:testnet': 0,
    'DOGE:testnet': 0,
    testnet: UNARMED,
    regtest: UNARMED,
});

// From the processing height, VM balance snapshots use fixed decimal notation so tiny balances
// pass the amount-format gate. Mainnet meets the required emission-format order from genesis;
// testnet cannot without moving this gate at or below its applied tip, which boot replay refuses.
addGate('vm_balance_snapshot_fixed_notation.VM_BALANCE_SNAPSHOT_FIXED_NOTATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165100,
    'LTC:testnet': 5127700,
    'DOGE:testnet': 68143300,
    testnet: UNARMED,
    regtest: UNARMED,
});

// Stop a rejected chunked assembler from storing a second copy of source bytes that its
// carriers already stored. Live from genesis on mainnet, armed on testnet per chain at the
// heights sized above, and active from genesis on regtest.
addGate('deploy_rejected_chunk_storage_cap_activation.DEPLOY_REJECTED_CHUNK_STORAGE_CAP_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165100,
    'LTC:testnet': 5127700,
    'DOGE:testnet': 68143300,
    testnet: UNARMED,
    regtest: 0,
});

// Bound AIRDROP parsing before holder expansion: cap wires at AIRDROP_MAX_LEGS and charge every
// listed tick against the same lookup allowance. Live from genesis on mainnet, armed on testnet
// per chain at the heights sized above, and active from genesis on regtest.
addGate('airdrop_leg_cap_activation.AIRDROP_LEG_CAP_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165100,
    'LTC:testnet': 5127700,
    'DOGE:testnet': 68143300,
    testnet: UNARMED,
    regtest: 0,
});
addGate('airdrop_leg_cap_activation.AIRDROP_MAX_LEGS', 'constant', 10);

// Make each controller-guard level consume the pre-existing two depth steps while keeping
// ordinary non-EXECUTE emissions on the execute-only rule. Live from genesis on mainnet, armed
// on testnet per chain at the heights sized above, and active from genesis on regtest.
addGate('guard_emission_depth_increment_activation.GUARD_EMISSION_DEPTH_INCREMENT_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165100,
    'LTC:testnet': 5127700,
    'DOGE:testnet': 68143300,
    testnet: UNARMED,
    regtest: 0,
});

// Refuse bridge locks and policy rows whose destination copy cannot fit the token namespace. Live
// from genesis on mainnet and armed per testnet chain at the heights above; producer and consumer
// open separately, so a destination refuses an unhardened-origin lock after its own height.
addGate('bridge_tick_hardening_activation.BRIDGE_TICK_HARDENING_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165100,
    'LTC:testnet': 5127700,
    'DOGE:testnet': 68143300,
    testnet: UNARMED,
    regtest: 0,
});

// Use one stake owner and signer set for membership, weight, burns, unstakes and reverts.
// Live from genesis on mainnet, armed on testnet per chain at the heights sized above, and active
// from genesis on regtest.
addGate('stake_ownership_consistency_activation.STAKE_OWNERSHIP_CONSISTENCY_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165100,
    'LTC:testnet': 5127700,
    'DOGE:testnet': 68143300,
    testnet: UNARMED,
    regtest: 0,
});

// Compare token-policy addresses by their stored row identity and combine case variants of one
// SEND recipient for gated handoffs. Live from genesis on mainnet, armed on testnet per chain at
// the heights sized above, and active from genesis on regtest.
addGate('address_identity_policy_activation.ADDRESS_IDENTITY_POLICY_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165100,
    'LTC:testnet': 5127700,
    'DOGE:testnet': 68143300,
    testnet: UNARMED,
    regtest: 0,
});
// Bound ATTEST batch signature work by count and by unique pubkey at the processing chain's
// own landing height. Live from genesis on mainnet, armed on testnet per chain at the heights
// sized above, and active from genesis on regtest.
addGate('attest_batch_sig_bound_activation.ATTEST_BATCH_SIG_BOUND_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165100,
    'LTC:testnet': 5127700,
    'DOGE:testnet': 68143300,
    testnet: UNARMED,
    regtest: 0,
});
// Reject non-canonical DISPENSER version spellings at the processing chain's own
// block_index. Live from genesis on mainnet, armed on testnet per chain at the heights sized
// above, and active from genesis on regtest.
addGate('dispenser_canonical_wire_activation.DISPENSER_CANONICAL_WIRE_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165100,
    'LTC:testnet': 5127700,
    'DOGE:testnet': 68143300,
    testnet: UNARMED,
    regtest: 0,
});
// Scan ATTEST mirror requests in pinned laps over local rows and charge the per-block cap
// only to binds, keyed on the applying block. The BTC-only reader uses bare testnet; per-chain
// keys keep TLTC and TDOGE boot records at their own future heights. Mainnet and regtest start at genesis.
addGate('attest_mirror_lap_scan_activation.ATTEST_MIRROR_LAP_SCAN_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165100,
    'LTC:testnet': 5127700,
    'DOGE:testnet': 68143300,
    testnet: 165100,
    regtest: 0,
});
// Reject holder-independent DIVIDEND and CALLBACK failures before loading the full holder
// history. Live from genesis on mainnet, armed on testnet per chain at the heights sized above,
// and active from genesis on regtest.
addGate('rejected_holder_scan_activation.REJECTED_HOLDER_SCAN_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165100,
    'LTC:testnet': 5127700,
    'DOGE:testnet': 68143300,
    testnet: UNARMED,
    regtest: 0,
});
// Parse and validate the canonical mirror-admission tail before deciding whether two
// XORACLE contents belong to one round. Armed from mainnet genesis and at the 1.0.0 testnet heights.
addGate('slash_oracle_admission_tail_activation.SLASH_ORACLE_ADMISSION_TAIL_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165100,
    'LTC:testnet': 5127700,
    'DOGE:testnet': 68143300,
    testnet: 165100,
    regtest: 0,
});
// Bind mirrored cross-chain signatures to the source reorg generation. Keep public networks
// waiting for a coordinated hub and indexer activation; exercise the new bytes on regtest.
addGate('consensus/cross_chain/revive_discriminator.REVIVE_DISCRIMINATOR_ACTIVATION', 'height', {
    mainnet: UNARMED,
    testnet: UNARMED,
    regtest: 0,
});
// Exempt legacy-era revive pairs only after the verifier rollout is activated. Limit this
// rule to snapshots below the discriminator gate, so post-cutover conflicts stay slashable.
addGate('actions/slash/resolve_slot.SLASH_REVIVE_HISTORICAL_EXEMPTION_ACTIVATION', 'height', {
    mainnet: UNARMED,
    testnet: UNARMED,
    regtest: 0,
});
// Charge each contract-stake row before loading the VM snapshot.
// Arm every network at its 1.0.0 release height (mainnet from genesis).
addGate('stake_snapshot_meter_activation.STAKE_SNAPSHOT_METER_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165210,
    'LTC:testnet': 5133800,
    'DOGE:testnet': 68146200,
    testnet: 165210,
    regtest: 0,
});
