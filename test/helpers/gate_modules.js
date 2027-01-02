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
 * Where the activation registry's gate modules live after W4 and W5, for the
 * suites that resolve a module from a registry key.
 *
 * W3 gave every gate a shim at src/<stem>.js; W4 (activation registry spec,
 * row 18) took the non-twin shims apart: the 25 predicate-only shims are gone
 * and their callers read the row through activeAt() by its literal key, the
 * 10 logic-bearing modules moved to their feature directories as
 * <stem>_gate.js with the registry key stem unchanged. W5 (row 21) did the
 * same to the 27 twins: 13 predicate-only shims deleted, 14 logic-bearing
 * twins at src/consensus/gates/<stem>_gate.js, and the four carriers under
 * src/consensus/ (the same tail in every consumer repo, D101). A suite that
 * walks the registry needs all of these facts, so they are written here once.
 *
 ********************************************************************/

'use strict';

const path = require('path');

const SRC = path.resolve(__dirname, '..', '..', 'src');

// Registry key stem -> the module's path under src/. The stem is still the id
// the logic pin and the v2 fingerprint know the module by; only the file moved.
const GATE_MODULE_PATHS = Object.freeze({
    amount_representability_activation: 'utility/validation/amount_representability_gate.js',
    attest_broadcast_fee_activation: 'actions/attest/gates/attest_broadcast_fee_gate.js',
    attest_request_cap_activation: 'actions/attest/gates/attest_request_cap_gate.js',
    caret_ref_strict_activation: 'db/database/caret_ref_strict_gate.js',
    contract_coin_fee_activation: 'consensus/contract_coin_fee.js',
    dispense_payment_tally_scale_activation: 'actions/dispense/dispense_payment_tally_scale_gate.js',
    dispenser_send_amount_compare_activation: 'db/dispensers/dispenser_send_amount_compare_gate.js',
    ledger_amount_precision_activation: 'consensus/ledger_amount_precision_gate.js',
    launch_validator_set: 'consensus/gates/launch_validator_set.js',
    oracle_preload_causality_activation: 'db/prices/oracle_preload_causality_gate.js',
    order_complete_residual_refund_activation: 'consensus/order_residual_refund_gate.js',
    ownership_escrow_holder_activation: 'consensus/ownership_escrow_gate.js',
    price_zero_validity_activation: 'actions/price/price_zero_validity_gate.js',
    slash_grid_activation: 'db/contracts/slash_grid_gate.js',
    capability_min_stake_history: 'consensus/capability_min_stake_history.js',
    // The W5 twins (row 21): one tail in every repo that carries them.
    anchor_reward_activation: 'consensus/gates/anchor_reward_gate.js',
    archive_rollback_author_scope_activation: 'consensus/gates/archive_rollback_author_scope_gate.js',
    attest_responsible_widening_activation: 'consensus/gates/attest_responsible_widening_gate.js',
    mainnet_launch_activation: 'consensus/gates/mainnet_launch_gate.js',
    mirror_admission_activation: 'consensus/gates/mirror_admission_gate.js',
    mirror_admission_margin_activation: 'consensus/gates/mirror_admission_margin_gate.js',
    price_pair_activation: 'consensus/gates/price_pair_gate.js',
    price_scale_activation: 'consensus/gates/price_scale_gate.js',
    rollcall_activation: 'consensus/gates/rollcall_gate.js',
    rollcall_gates_activation: 'consensus/gates/rollcall_gates_gate.js',
    stake_weight_collation_activation: 'consensus/gates/stake_weight_collation_gate.js',
    state_commitment_activation: 'consensus/gates/state_commitment_gate.js',
    state_subtree_activation: 'consensus/gates/state_subtree_gate.js',
    swq_source_cap_activation: 'consensus/gates/swq_source_cap_gate.js',
    train_activation: 'consensus/gates/train_gate.js',
    // The four moved carriers (row 21), keyed by the registry stem they kept.
    stateHash: 'consensus/state_hash.js',
    equivocation_header: 'consensus/equivocation_header.js',
    stake_weighted_quorum: 'consensus/stake_weighted_quorum.js',
    snapshot_reorg_buffer: 'consensus/snapshot_reorg_buffer.js',
});

// The key stems whose predicates use activeAt() directly: the W4 and W5
// predicate-only rows plus later gates added without a carrier module. No module
// exports these rows; callers spell the key at the call site.
const REPLACED_STEMS = Object.freeze([
    'anchor_activation',
    'attest_admission_activation',
    'dispense_cancelling_match_activation',
    'dispenser_caps_activation',
    'dispenser_freshness_activation',
    'dispenser_freshness_shape_activation',
    'dispenser_ownership_cancel_activation',
    'list_owner_activation',
    'oracle_snapshot_age_causality_activation',
    'oracle_stale_round_visibility_activation',
    'price_fee_batch_landed_activation',
    'slash_ledger_consolidation_activation',
    'stake_key_reuse_activation',
    'sweep_zero_leg_activation',
    'tick_namespace_activation',
    'vm_deploy_lint_pkg3_activation',
    'vm_exec_lint_activation',
    'vm_lint_global_alias_activation',
    'attest_relay_activation',
    'attest_response_mirror_activation',
    'attest_zero_conf_activation',
    'checkpoint_commitment_activation',
    'cross_chain_royalty_activation',
    'list_edit_resolution_activation',
    'price_sig_tally_activation',
    'retraction_signing_activation',
    'state_key_collation_activation',
    'token_bridge_activation',
    'token_policy_activation',
    'xchain_bridge_activation',
]);

// Key stems born in the registry after W5: no module ever exported them, the
// callers read the row through activeAt() by its literal key from the start.
// Kept apart from REPLACED_STEMS so that list stays the W4 and W5 census.
const REGISTRY_ONLY_STEMS = Object.freeze([
    'attest_chain_response_activation',
    'contract_work_limit_activation',
    'contract_bulk_emission_refusal_activation',
    'archive_body_digest_activation',
    'deploy_chunk_group_activation',
    'dispatch_quorum',
    'stake_key_proof_activation',
    'order_expiry_cap_activation',
    'execute_native_metered_gas_activation',
    'capability_snapshot_proof_activation',
    'anchor_checkpoint_seq_bind_activation',
    'anchor_archive_fold_term_activation',
    'anchor_empty_fold_reject_activation',
    'cooldown_maturity_escrow_reversal_activation',
    'dispenser_refill_policy_activation',
    'dispenser_settlement_price_activation',
    'dispenser_freshness_proven_use_activation',
    'empty_allow_list_denies_activation',
    'list_edit_remove_activation',
    'token_gate_list_at_block',
    'order_swap_maker_policy_admission',
    'list_reference_validity_activation',
    'list_head_follows_edit_chain',
    'callback_compensation_activation',
    'vote_callback_binding_activation',
    'contract_slash_active_first_activation',
    'order_swap_payout_policy_activation',
    'issue_policy_list_detach',
    'archive_match_count_activation',
    'anchor_bundle_order_activation',
    'anchor_fold_activation',
    'anchor_row_root_activation',
    'archive_section_verdict_activation',
    'bridge_policy_detach_activation',
    'bridge_row_fields_terminal_activation',
    'vm_lint_optional_chain_heights',
    'bigint_surface_strip_heights',
    'gas_ceiling_exhausted_heights',
    'vm_lint_banned_with_heights',
    'vm_lint_nesting_depth_activation',
    'vm_lint_destructure_heights',
    'vm_lint_syntax_depth_heights',
    'nested_execute_gas_sum_activation',
    'swap_edit_rematch_activation',
    'market_list_source_activation',
    'list_change_rematch_activation',
    'list_share_producer_activation',
    'list_share_consumer_activation',
    'list_meta_activation',
    'list_share_activation',
    'list_union_activation',
    'list_transfer_activation',
    'list_address_ref_activation',
    'list_tick_coin_activation',
    'oracle_price_age_hourly_activation',
    'oracle_hourly_window_activation',
    'oracle_round_time_activation',
    'send_caret_pack_key_activation',
    'dispenser_delay_protocol_time_activation',
    'bridge_policy_refusal_record_activation',
    'price_wire_trailing_activation',
    'oracle_snapshot_age_seconds_activation',
    'attest_relay_fee_activation',
    'attest_relay_response_deadline_activation',
    'bet_feed_list_edit_activation',
    'cross_chain_offer_list_export_activation',
    'cross_chain_remote_token_activation',
    'send_gated_total_tick_id_activation',
    'action_admission_dispatched_only',
    'anchor_fold_reissue_source_author_activation',
    'resource_fault_signal_heights',
    'host_fault_halt_heights',
    'host_error_stack_strip_heights',
    'json_stringify_reentry_heights',
    'native_stack_terminal_heights',
    'order_match_price_cross_activation',
    'order_match_waiting_price_activation',
    'remote_token_admission_activation',
    'return_oversize_heights',
    'metered_size_limit_heights',
    'vote_settlement_exact_activation',
    'settlement_bounds_activation',
    'pass_progress_retirement_activation',
    'slash_historical_set_activation',
    'anchor_reward_copy_selection_activation',
    'token_supply_representation_activation',
    'dispenser_fiat_pricing_activation',
    'bridge_policy_apply_order_activation',
    'vm_emission_amount_format_activation',
    'execute_fee_cap_activation',
    'deploy_fee_cap_activation',
    'guard_gas_single_view_activation',
    'savepoint_cache_invalidation_activation',
    'vote_v3_tick_existence_activation',
    'match_origin_open_activation',
    'match_equal_price_oldest_first_activation',
    'reassemble_chunk_parent_status_activation',
    'unstake_delegated_row_journal_activation',
    'active_stake_collation_activation',
    'attest_callback_batch_position_activation',
    'airdrop_native_fee_tally_activation',
    'batch_airdrop_leg_weight_activation',
    'bridge_escrow_anchor_match_activation',
    'archive_orphan_geometry_activation',
    'bridge_checkpoint_v3_section_activation',
    'tick_cache_null_prototype_activation',
    'airdrop_native_fee_tally_rollback_activation',
    'guard_emitted_host_discriminator_activation',
    'archive_v1_reissue_refusal_activation',
    'same_token_offer_refusal_activation',
    'dispenser_canonical_wire_activation',
    'deploy_rejected_chunk_storage_cap_activation',
    'airdrop_leg_cap_activation',
    'guard_emission_depth_increment_activation',
    'bridge_tick_hardening_activation',
    'stake_ownership_consistency_activation',
    'address_identity_policy_activation',
    'attest_batch_sig_bound_activation',
    'attest_mirror_lap_scan_activation',
    'rejected_holder_scan_activation',
    'slash_oracle_admission_tail_activation',
    'revive_discriminator_activation',
    'slash_revive_historical_exemption_activation',
    'dividend_empty_allow_list_denies_activation',
    'airdrop_zero_legs_omitted_activation',
    'tick_normalize_activation',
    'archive_rollcall_presence_activation',
    'checkpoint_supersede_activation',
    'vm_token_info_legacy_window',
    'vm_balance_snapshot_fixed_notation',
    'stake_snapshot_meter_activation',
    'bridge_revive_admission',
    'transaction_payment_activation',
    'attest_responsible_pay_activation',
    'anchor_replay_status_node_class_activation',
    'touched_key_cap_activation',
    'touched_key_cap_deactivation',
    'malformed_send_bulk_activation',
    'ledger_key_merge_activation',
    'issue_no_tx_replay_activation',
    'deploy_failed_run_fee_activation',
    'send_required_fields_activation',
    'price_batch_admission_activation',
    'price_landed_median_bound_activation',
    'sweep_list_sleep_activation',
    'source_payout_list_policy_activation',
    'cross_chain_offers_closed_activation',
    'cross_chain_transfers_closed_activation',
    'xchain_fee_mode_all_chains_activation',
    'xchain_name_reserved_activation',
    'dispenser_send_legs_activation',
    'attest_contract_request_refusal_activation',
    'bridge_escrow_release_scope_activation',
    'capability_coverage_fail_closed_activation',
    'swap_positive_balance_amounts_activation',
    'vote_decide_horizon_activation',
    'contract_delegation_slot_bound_activation',
    'vm_payable_address_heights',
    'vm_allocation_meter_activation',
    'vm_native_depth_activation',
    'vm_math_exact_arith_activation',
    'wallet_chunk_reveal_policy',
    'wallet_cpfp_descriptor_parity',
    'wallet_atomic_fee_rate_policy',
    'attest_refused_v0_slot_activation',
    'list_remove_by_address_id_activation',
    'checkpoint_superseder_quorum_activation',
    'anchor_supersession_marker_activation',
    'anchor_stable_due_activation',
]);

const REPLACED = new Set(REPLACED_STEMS.concat(REGISTRY_ONLY_STEMS));

/**
 * The absolute path of the module that exports a registry key's rows, or
 * null when W4 or W5 replaced that module's predicate with activeAt(), or the
 * row was born in the registry with no module (REGISTRY_ONLY_STEMS).
 * @param {string} stem  the registry key stem (`<stem>.<EXPORT>`)
 * @returns {?string}
 */
function modulePathFor(stem) {
    if (REPLACED.has(stem)) return null;
    return path.join(SRC, GATE_MODULE_PATHS[stem] || (stem + '.js'));
}

/**
 * Answers `value` for one registry key from the registry's activeAt() and
 * leaves every other key on the real predicate. Before W4 a suite stubbed the
 * shim's own predicate; the callers now read the row through the registry
 * module object, so this is the same seam one level down. Repeated calls in
 * one test re-use the one stub (sinon refuses to wrap a method twice), and
 * `sinon.restore()` puts the real activeAt() back.
 * @param {object} sinon  the suite's sinon (the default sandbox)
 * @param {string} key    the registry key, `<stem>.<EXPORT>`
 * @param {boolean} value what activeAt() answers for that key
 * @returns {object} the activeAt stub, for a later `.withArgs(key).returns(...)`
 */
function stubActiveAt(sinon, key, value) {
    const registry = require(path.join(SRC, 'consensus', 'gate_registry'));
    const stub = typeof registry.activeAt.restore === 'function'
        ? registry.activeAt
        : sinon.stub(registry, 'activeAt').callThrough();
    stub.withArgs(key).returns(value);
    return stub;
}

/**
 * A per-key handle over the one activeAt() stub, shaped like the predicate stub
 * a suite held before the module went (`returns`, `callsFake`, `restore`,
 * `calledWith`), so a fixture can hand its cases one gate to drive without
 * touching the other keys it stubbed. `restore()` puts the real row back for
 * THIS key only (the stub stays for the others); `sinon.restore()` removes it all.
 * @param {object} sinon  the suite's sinon (the default sandbox)
 * @param {string} key    the registry key, `<stem>.<EXPORT>`
 * @param {boolean} value what activeAt() answers for that key until changed
 * @returns {{stub: object, returns: Function, callsFake: Function, restore: Function, calledWith: Function}}
 */
function stubGate(sinon, key, value) {
    const stub = stubActiveAt(sinon, key, value);
    const handle = {
        stub,
        returns(v) { stub.withArgs(key).returns(v); return handle; },
        // fn receives activeAt's own arguments: (key, network, coin, height, time).
        callsFake(fn) { stub.withArgs(key).callsFake(fn); return handle; },
        restore() { stub.withArgs(key).callThrough(); return handle; },
        // The predicate's (clock, network) order is gone: pass activeAt's
        // (network, coin, height, time) after the key.
        calledWith(...args) { return stub.calledWith(key, ...args); },
    };
    return handle;
}

module.exports = { SRC, GATE_MODULE_PATHS, REPLACED_STEMS, REGISTRY_ONLY_STEMS, modulePathFor, stubActiveAt, stubGate };
