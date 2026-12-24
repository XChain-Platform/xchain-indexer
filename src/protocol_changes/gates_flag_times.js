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
 * The registry's own constants as rows: the 50 flag-day instants the
 * time-table parts share and the compiled consensus-version pin, under the
 * `protocol_changes.<NAME>` keys the entry has always exported them by. The
 * values stay declared in flag_times.js, flag_times_batch_fees.js and
 * consensus_version.js with their rulings, because the time-table parts read
 * them by require and cannot reach the entry without a cycle; this part only
 * registers them, so rows() carries what the entry exports.
 *
 * The indexer-only rows registered after gates_7.js come first; the constants follow.
 *
 ********************************************************************/

'use strict';

const { addGate, UNARMED, UNPINNED } = require('./shared_rows.js');
const { CONSENSUS_VERSION } = require('./consensus_version.js');
const {
    VM_BANNED_ASYNC_MAINNET_TIME,
    NATIVE_FEE_PRICE_TIME_GATE_MAINNET_TIME,
    UNCAPPED_MAX_SUPPLY_ZERO_MAINNET_TIME,
    CROSS_SETTLE_CAP_MAINNET_TIME,
    BATCH_ROOT_SUB_INDEX_MAINNET_TIME,
    ISSUE_INHERITED_MINT_WINDOW_MAINNET_TIME,
    ISSUE_INHERITED_MINT_WINDOW_TESTNET_TIME,
    DEPLOY_DEFERRED_ASSEMBLY_MAINNET_TIME,
    DEPLOY_DEFERRED_ASSEMBLY_TESTNET_TIME,
    CONTRACT_META_REQUIRED_MAINNET_TIME,
    CONTRACT_META_REQUIRED_TESTNET_TIME,
    BROADCAST_FEE_LENGTH_MAINNET_TIME,
    BROADCAST_FEE_LENGTH_TESTNET_TIME,
    CONTROLLER_CUSTODY_GUARD_MAINNET_TIME,
    CONTROLLER_CUSTODY_GUARD_TESTNET_TIME,
    OWNER_WITHDRAW_OPT_IN_MAINNET_TIME,
    OWNER_WITHDRAW_OPT_IN_TESTNET_TIME,
    READONLY_ACCESSOR_OWN_KEY_MAINNET_TIME,
    READONLY_ACCESSOR_OWN_KEY_TESTNET_TIME,
    APPLY_LENGTH_METER_MAINNET_TIME,
    APPLY_LENGTH_METER_TESTNET_TIME,
    GAS_CEILING_SUCCESS_MAINNET_TIME,
    GAS_CEILING_SUCCESS_TESTNET_TIME,
    STAKE_SNAPSHOT_DECIMAL_STRINGS_MAINNET_TIME,
    STAKE_SNAPSHOT_DECIMAL_STRINGS_TESTNET_TIME,
    ITER_SET_METER_MAINNET_TIME,
    ITER_SET_METER_TESTNET_TIME,
    LINT_REGEX_GROUP_DEPTH_MAINNET_TIME,
    LINT_REGEX_GROUP_DEPTH_TESTNET_TIME,
    LINT_TOKENIZER_COMPLETE_MAINNET_TIME,
    LINT_TOKENIZER_COMPLETE_TESTNET_TIME,
    DISPENSER_REFILL_MAINNET_TIME,
    DISPENSER_REFILL_TESTNET_TIME,
    STAKE_DELEGATED_SIGNING_KEY_MAINNET_TIME,
    STAKE_DELEGATED_SIGNING_KEY_TESTNET_TIME,
    EXACT_INTEGER_WIRE_FIELDS_MAINNET_TIME,
    EXACT_INTEGER_WIRE_FIELDS_TESTNET_TIME,
    SLASH_XANCPUB_PUBLISHER_PAIR_MAINNET_TIME,
    SLASH_XANCPUB_PUBLISHER_PAIR_TESTNET_TIME,
    STAKE_SNAPSHOT_SLASH_WINDOW_MAINNET_TIME,
    STAKE_SNAPSHOT_SLASH_WINDOW_TESTNET_TIME,
    DELEGATION_ROTATE_IN_WINDOW_MAINNET_TIME,
    DELEGATION_ROTATE_IN_WINDOW_TESTNET_TIME,
    SLASH_ATTEST_MULTIROUND_EXEMPT_MAINNET_TIME,
    SLASH_ATTEST_MULTIROUND_EXEMPT_TESTNET_TIME,
    HOST_CALL_BOUNDS_MAINNET_TIME,
    HOST_CALL_BOUNDS_TESTNET_TIME,
    GATEWAY_OWN_KEY_MAINNET_TIME,
    GATEWAY_OWN_KEY_TESTNET_TIME,
    ATTEST_REQUEST_BYTES_MAINNET_TIME,
    ATTEST_REQUEST_BYTES_TESTNET_TIME,
    PER_ELEMENT_METER_MAINNET_TIME,
    PER_ELEMENT_METER_TESTNET_TIME,
    STRING_RESULT_METER_MAINNET_TIME,
    STRING_RESULT_METER_TESTNET_TIME,
    STRING_RECEIVER_METER_MAINNET_TIME,
    STRING_RECEIVER_METER_TESTNET_TIME,
    TOSTRING_SIZE_METER_MAINNET_TIME,
    TOSTRING_SIZE_METER_TESTNET_TIME,
    STATE_KEY_STORABLE_MAINNET_TIME,
    STATE_KEY_STORABLE_TESTNET_TIME,
    ORDER_GET_ADDRESS_COIN_MAINNET_TIME,
    ORDER_GET_ADDRESS_COIN_TESTNET_TIME,
} = require('./flag_times.js');
const {
    BATCH_ISSUANCE_LIMITS_MAINNET_TIME,
    BATCH_COST_WEIGHTING_MAINNET_TIME,
    EMISSION_ISSUANCE_LIMITS_MAINNET_TIME,
    UNIFIED_FEES_SWEEP_CALLBACK_MAINNET_TIME,
    UNIFIED_FEES_SWEEP_CALLBACK_TESTNET_TIME,
} = require('./flag_times_batch_fees.js');

// Keep capability coverage holds fail-closed after the processing-chain flag day. Mainnet
// and testnet remain unarmed until every indexer can take the same liveness boundary.
addGate('capability_coverage_fail_closed_activation.CAPABILITY_COVERAGE_FAIL_CLOSED_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': UNARMED, 'LTC:mainnet': UNARMED, 'DOGE:mainnet': UNARMED,
    testnet: UNARMED, 'BTC:testnet': UNARMED, 'LTC:testnet': UNARMED, 'DOGE:testnet': UNARMED,
    regtest: 0,
});

// Refuse non-positive same-chain SWAP balance asks and prevent old non-positive offers from matching.
addGate('swap_positive_balance_amounts_activation.SWAP_POSITIVE_BALANCE_AMOUNTS_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': UNARMED, 'LTC:mainnet': UNARMED, 'DOGE:mainnet': UNARMED, testnet: UNARMED, 'BTC:testnet': UNARMED, 'LTC:testnet': UNARMED, 'DOGE:testnet': UNARMED, regtest: 0 });

// Refuse a VOTE v0 poll that sets DECIDE_THRESHOLD and ends more than MAX_DECIDE_POLL_BLOCKS
// after its creation block. Read at the create's own block, so a poll already open keeps running.
addGate('vote_decide_horizon_activation.VOTE_DECIDE_HORIZON_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': UNARMED, 'LTC:mainnet': UNARMED, 'DOGE:mainnet': UNARMED,
    testnet: UNARMED, 'BTC:testnet': UNARMED, 'LTC:testnet': UNARMED, 'DOGE:testnet': UNARMED,
    regtest: 0,
});

// Expose the VM's chain-aware native payment-address validator to contracts. The
// processing chain and network select the address parameters. Live networks stay
// unarmed until an operator names coordinated activation heights.
addGate('vm_payable_address_heights.VM_PAYABLE_ADDRESS_ACTIVATION', 'height', {
    mainnet: UNARMED,
    'BTC:mainnet': UNARMED,
    'LTC:mainnet': UNARMED,
    'DOGE:mainnet': UNARMED,
    testnet: UNARMED,
    'BTC:testnet': UNARMED,
    'LTC:testnet': UNARMED,
    'DOGE:testnet': UNARMED,
    regtest: 0,
});

// Bind ownership escrow release to the offer that currently holds the gate.
addGate('ownership_escrow_holder_activation.OWNERSHIP_ESCROW_HOLDER_ACTIVATION', 'height', {
    mainnet: UNARMED,
    'BTC:mainnet': UNARMED,
    'LTC:mainnet': UNARMED,
    'DOGE:mainnet': UNARMED,
    'BTC:testnet': UNARMED,
    'LTC:testnet': UNARMED,
    'DOGE:testnet': UNARMED,
    testnet: UNARMED,
    regtest: 0,
});

// Charge a contract for the memory its values take before they are made, so a run spends its
// gas before it can exhaust the isolate. The VM may only be armed on a chain where every
// function a contract can reach there has a price. Live networks stay unarmed until an
// operator names coordinated activation heights. MUST equal xchain-vm ALLOCATION_METER_ACTIVATION.
addGate('vm_allocation_meter_activation.VM_ALLOCATION_METER_ACTIVATION', 'height', {
    mainnet: UNARMED,
    'BTC:mainnet': UNARMED,
    'LTC:mainnet': UNARMED,
    'DOGE:mainnet': UNARMED,
    testnet: UNARMED,
    'BTC:testnet': UNARMED,
    'LTC:testnet': UNARMED,
    'DOGE:testnet': UNARMED,
    regtest: 0,
});

// VM exact-arithmetic height map. Live networks are not yet pinned; the VM
// resolver activates it from regtest genesis.
addGate('vm_math_exact_arith_activation.VM_MATH_EXACT_ARITH_ACTIVATION', 'height', {
    'BTC:mainnet': UNPINNED, 'LTC:mainnet': UNPINNED, 'DOGE:mainnet': UNPINNED,
    'BTC:testnet': UNPINNED, 'LTC:testnet': UNPINNED, 'DOGE:testnet': UNPINNED,
});

// Suppress oversized VM returns without rolling back a successful run. The VM
// emits the flag this row makes consensus-visible; XEXEC keeps state and reports
// payload_too_large, while controller guards deny and manifest reads fail.
// MUST equal xchain-vm RETURN_OVERSIZE_ACTIVATION.
addGate('return_oversize_heights.RETURN_OVERSIZE_ACTIVATION', 'height', {
    'BTC:mainnet': UNARMED, 'LTC:mainnet': UNARMED, 'DOGE:mainnet': UNARMED,
    'BTC:testnet': UNARMED, 'LTC:testnet': UNARMED, 'DOGE:testnet': UNARMED,
    testnet: UNARMED,
    regtest: 0,
});

// Keep a refused user-broadcast ATTEST request from occupying the single v0 slot.
addGate('attest_refused_v0_slot_activation.ATTEST_REFUSED_V0_SLOT_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': UNARMED, 'LTC:mainnet': UNARMED, 'DOGE:mainnet': UNARMED,
    testnet: UNARMED, 'BTC:testnet': UNARMED, 'LTC:testnet': UNARMED, 'DOGE:testnet': UNARMED,
    regtest: 0,
});

// Match an address-list removal to the deterministic stored address id before format checks.
addGate('list_remove_by_address_id_activation.LIST_REMOVE_BY_ADDRESS_ID_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': UNARMED, 'LTC:mainnet': UNARMED, 'DOGE:mainnet': UNARMED,
    testnet: UNARMED, 'BTC:testnet': UNARMED, 'LTC:testnet': UNARMED, 'DOGE:testnet': UNARMED,
    regtest: 0,
});

// Require mirrored checkpoint supersession markers to establish their own quorum.
addGate('checkpoint_superseder_quorum_activation.CHECKPOINT_SUPERSEDER_QUORUM_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': UNARMED, 'LTC:mainnet': UNARMED, 'DOGE:mainnet': UNARMED,
    testnet: UNARMED, 'BTC:testnet': UNARMED, 'LTC:testnet': UNARMED, 'DOGE:testnet': UNARMED,
    regtest: 0,
});

// protocol_changes
addGate('protocol_changes.VM_BANNED_ASYNC_MAINNET_TIME', 'constant', VM_BANNED_ASYNC_MAINNET_TIME);
addGate('protocol_changes.NATIVE_FEE_PRICE_TIME_GATE_MAINNET_TIME', 'constant', NATIVE_FEE_PRICE_TIME_GATE_MAINNET_TIME);
addGate('protocol_changes.CONSENSUS_VERSION', 'constant', CONSENSUS_VERSION);
addGate('protocol_changes.UNCAPPED_MAX_SUPPLY_ZERO_MAINNET_TIME', 'constant', UNCAPPED_MAX_SUPPLY_ZERO_MAINNET_TIME);
addGate('protocol_changes.CROSS_SETTLE_CAP_MAINNET_TIME', 'constant', CROSS_SETTLE_CAP_MAINNET_TIME);
addGate('protocol_changes.BATCH_ROOT_SUB_INDEX_MAINNET_TIME', 'constant', BATCH_ROOT_SUB_INDEX_MAINNET_TIME);
addGate('protocol_changes.ISSUE_INHERITED_MINT_WINDOW_MAINNET_TIME', 'constant', ISSUE_INHERITED_MINT_WINDOW_MAINNET_TIME);
addGate('protocol_changes.ISSUE_INHERITED_MINT_WINDOW_TESTNET_TIME', 'constant', ISSUE_INHERITED_MINT_WINDOW_TESTNET_TIME);
addGate('protocol_changes.DEPLOY_DEFERRED_ASSEMBLY_MAINNET_TIME', 'constant', DEPLOY_DEFERRED_ASSEMBLY_MAINNET_TIME);
addGate('protocol_changes.DEPLOY_DEFERRED_ASSEMBLY_TESTNET_TIME', 'constant', DEPLOY_DEFERRED_ASSEMBLY_TESTNET_TIME);
addGate('protocol_changes.CONTRACT_META_REQUIRED_MAINNET_TIME', 'constant', CONTRACT_META_REQUIRED_MAINNET_TIME);
addGate('protocol_changes.CONTRACT_META_REQUIRED_TESTNET_TIME', 'constant', CONTRACT_META_REQUIRED_TESTNET_TIME);
addGate('protocol_changes.BATCH_ISSUANCE_LIMITS_MAINNET_TIME', 'constant', BATCH_ISSUANCE_LIMITS_MAINNET_TIME);
addGate('protocol_changes.BATCH_COST_WEIGHTING_MAINNET_TIME', 'constant', BATCH_COST_WEIGHTING_MAINNET_TIME);
addGate('protocol_changes.EMISSION_ISSUANCE_LIMITS_MAINNET_TIME', 'constant', EMISSION_ISSUANCE_LIMITS_MAINNET_TIME);
addGate('protocol_changes.UNIFIED_FEES_SWEEP_CALLBACK_MAINNET_TIME', 'constant', UNIFIED_FEES_SWEEP_CALLBACK_MAINNET_TIME);
addGate('protocol_changes.UNIFIED_FEES_SWEEP_CALLBACK_TESTNET_TIME', 'constant', UNIFIED_FEES_SWEEP_CALLBACK_TESTNET_TIME);
addGate('protocol_changes.BROADCAST_FEE_LENGTH_MAINNET_TIME', 'constant', BROADCAST_FEE_LENGTH_MAINNET_TIME);
addGate('protocol_changes.BROADCAST_FEE_LENGTH_TESTNET_TIME', 'constant', BROADCAST_FEE_LENGTH_TESTNET_TIME);
addGate('protocol_changes.CONTROLLER_CUSTODY_GUARD_MAINNET_TIME', 'constant', CONTROLLER_CUSTODY_GUARD_MAINNET_TIME);
addGate('protocol_changes.CONTROLLER_CUSTODY_GUARD_TESTNET_TIME', 'constant', CONTROLLER_CUSTODY_GUARD_TESTNET_TIME);
addGate('protocol_changes.OWNER_WITHDRAW_OPT_IN_MAINNET_TIME', 'constant', OWNER_WITHDRAW_OPT_IN_MAINNET_TIME);
addGate('protocol_changes.OWNER_WITHDRAW_OPT_IN_TESTNET_TIME', 'constant', OWNER_WITHDRAW_OPT_IN_TESTNET_TIME);
addGate('protocol_changes.READONLY_ACCESSOR_OWN_KEY_MAINNET_TIME', 'constant', READONLY_ACCESSOR_OWN_KEY_MAINNET_TIME);
addGate('protocol_changes.READONLY_ACCESSOR_OWN_KEY_TESTNET_TIME', 'constant', READONLY_ACCESSOR_OWN_KEY_TESTNET_TIME);
addGate('protocol_changes.APPLY_LENGTH_METER_MAINNET_TIME', 'constant', APPLY_LENGTH_METER_MAINNET_TIME);
addGate('protocol_changes.APPLY_LENGTH_METER_TESTNET_TIME', 'constant', APPLY_LENGTH_METER_TESTNET_TIME);
addGate('protocol_changes.GAS_CEILING_SUCCESS_MAINNET_TIME', 'constant', GAS_CEILING_SUCCESS_MAINNET_TIME);
addGate('protocol_changes.GAS_CEILING_SUCCESS_TESTNET_TIME', 'constant', GAS_CEILING_SUCCESS_TESTNET_TIME);
addGate('protocol_changes.STAKE_SNAPSHOT_DECIMAL_STRINGS_MAINNET_TIME', 'constant', STAKE_SNAPSHOT_DECIMAL_STRINGS_MAINNET_TIME);
addGate('protocol_changes.STAKE_SNAPSHOT_DECIMAL_STRINGS_TESTNET_TIME', 'constant', STAKE_SNAPSHOT_DECIMAL_STRINGS_TESTNET_TIME);
addGate('protocol_changes.ITER_SET_METER_MAINNET_TIME', 'constant', ITER_SET_METER_MAINNET_TIME);
addGate('protocol_changes.ITER_SET_METER_TESTNET_TIME', 'constant', ITER_SET_METER_TESTNET_TIME);
addGate('protocol_changes.LINT_REGEX_GROUP_DEPTH_MAINNET_TIME', 'constant', LINT_REGEX_GROUP_DEPTH_MAINNET_TIME);
addGate('protocol_changes.LINT_REGEX_GROUP_DEPTH_TESTNET_TIME', 'constant', LINT_REGEX_GROUP_DEPTH_TESTNET_TIME);
addGate('protocol_changes.LINT_TOKENIZER_COMPLETE_MAINNET_TIME', 'constant', LINT_TOKENIZER_COMPLETE_MAINNET_TIME);
addGate('protocol_changes.LINT_TOKENIZER_COMPLETE_TESTNET_TIME', 'constant', LINT_TOKENIZER_COMPLETE_TESTNET_TIME);
addGate('protocol_changes.DISPENSER_REFILL_MAINNET_TIME', 'constant', DISPENSER_REFILL_MAINNET_TIME);
addGate('protocol_changes.DISPENSER_REFILL_TESTNET_TIME', 'constant', DISPENSER_REFILL_TESTNET_TIME);
addGate('protocol_changes.STAKE_DELEGATED_SIGNING_KEY_MAINNET_TIME', 'constant', STAKE_DELEGATED_SIGNING_KEY_MAINNET_TIME);
addGate('protocol_changes.STAKE_DELEGATED_SIGNING_KEY_TESTNET_TIME', 'constant', STAKE_DELEGATED_SIGNING_KEY_TESTNET_TIME);
addGate('protocol_changes.EXACT_INTEGER_WIRE_FIELDS_MAINNET_TIME', 'constant', EXACT_INTEGER_WIRE_FIELDS_MAINNET_TIME);
addGate('protocol_changes.EXACT_INTEGER_WIRE_FIELDS_TESTNET_TIME', 'constant', EXACT_INTEGER_WIRE_FIELDS_TESTNET_TIME);
addGate('protocol_changes.SLASH_XANCPUB_PUBLISHER_PAIR_MAINNET_TIME', 'constant', SLASH_XANCPUB_PUBLISHER_PAIR_MAINNET_TIME);
addGate('protocol_changes.SLASH_XANCPUB_PUBLISHER_PAIR_TESTNET_TIME', 'constant', SLASH_XANCPUB_PUBLISHER_PAIR_TESTNET_TIME);
addGate('protocol_changes.STAKE_SNAPSHOT_SLASH_WINDOW_MAINNET_TIME', 'constant', STAKE_SNAPSHOT_SLASH_WINDOW_MAINNET_TIME);
addGate('protocol_changes.STAKE_SNAPSHOT_SLASH_WINDOW_TESTNET_TIME', 'constant', STAKE_SNAPSHOT_SLASH_WINDOW_TESTNET_TIME);
addGate('protocol_changes.DELEGATION_ROTATE_IN_WINDOW_MAINNET_TIME', 'constant', DELEGATION_ROTATE_IN_WINDOW_MAINNET_TIME);
addGate('protocol_changes.DELEGATION_ROTATE_IN_WINDOW_TESTNET_TIME', 'constant', DELEGATION_ROTATE_IN_WINDOW_TESTNET_TIME);
addGate('protocol_changes.SLASH_ATTEST_MULTIROUND_EXEMPT_MAINNET_TIME', 'constant', SLASH_ATTEST_MULTIROUND_EXEMPT_MAINNET_TIME);
addGate('protocol_changes.SLASH_ATTEST_MULTIROUND_EXEMPT_TESTNET_TIME', 'constant', SLASH_ATTEST_MULTIROUND_EXEMPT_TESTNET_TIME);
addGate('protocol_changes.HOST_CALL_BOUNDS_MAINNET_TIME', 'constant', HOST_CALL_BOUNDS_MAINNET_TIME);
addGate('protocol_changes.HOST_CALL_BOUNDS_TESTNET_TIME', 'constant', HOST_CALL_BOUNDS_TESTNET_TIME);
addGate('protocol_changes.GATEWAY_OWN_KEY_MAINNET_TIME', 'constant', GATEWAY_OWN_KEY_MAINNET_TIME);
addGate('protocol_changes.GATEWAY_OWN_KEY_TESTNET_TIME', 'constant', GATEWAY_OWN_KEY_TESTNET_TIME);
addGate('protocol_changes.ATTEST_REQUEST_BYTES_MAINNET_TIME', 'constant', ATTEST_REQUEST_BYTES_MAINNET_TIME);
addGate('protocol_changes.ATTEST_REQUEST_BYTES_TESTNET_TIME', 'constant', ATTEST_REQUEST_BYTES_TESTNET_TIME);
addGate('protocol_changes.PER_ELEMENT_METER_MAINNET_TIME', 'constant', PER_ELEMENT_METER_MAINNET_TIME);
addGate('protocol_changes.PER_ELEMENT_METER_TESTNET_TIME', 'constant', PER_ELEMENT_METER_TESTNET_TIME);
addGate('protocol_changes.STRING_RESULT_METER_MAINNET_TIME', 'constant', STRING_RESULT_METER_MAINNET_TIME);
addGate('protocol_changes.STRING_RESULT_METER_TESTNET_TIME', 'constant', STRING_RESULT_METER_TESTNET_TIME);
addGate('protocol_changes.STRING_RECEIVER_METER_MAINNET_TIME', 'constant', STRING_RECEIVER_METER_MAINNET_TIME);
addGate('protocol_changes.STRING_RECEIVER_METER_TESTNET_TIME', 'constant', STRING_RECEIVER_METER_TESTNET_TIME);
addGate('protocol_changes.TOSTRING_SIZE_METER_MAINNET_TIME', 'constant', TOSTRING_SIZE_METER_MAINNET_TIME);
addGate('protocol_changes.TOSTRING_SIZE_METER_TESTNET_TIME', 'constant', TOSTRING_SIZE_METER_TESTNET_TIME);
addGate('protocol_changes.STATE_KEY_STORABLE_MAINNET_TIME', 'constant', STATE_KEY_STORABLE_MAINNET_TIME);
addGate('protocol_changes.STATE_KEY_STORABLE_TESTNET_TIME', 'constant', STATE_KEY_STORABLE_TESTNET_TIME);
addGate('protocol_changes.ORDER_GET_ADDRESS_COIN_MAINNET_TIME', 'constant', ORDER_GET_ADDRESS_COIN_MAINNET_TIME);
addGate('protocol_changes.ORDER_GET_ADDRESS_COIN_TESTNET_TIME', 'constant', ORDER_GET_ADDRESS_COIN_TESTNET_TIME);

// vm_lint_destructure_heights
addGate('vm_lint_destructure_heights.VM_LINT_DESTRUCTURE_ACTIVATION', 'height', {
    'BTC:mainnet': 0,
    'LTC:mainnet': 0,
    'DOGE:mainnet': 0,
    'BTC:testnet': 156230,
    'LTC:testnet': 4912984,
    'DOGE:testnet': 67989993,
    testnet: UNARMED,
    regtest: 0,
});

// vm_lint_syntax_depth_heights
// Height on the processing chain's own block_index. At or above it the deploy lint
// refuses a source over the VM's fixed syntax-depth bound before any recursive pass,
// enforces the delimiter-nesting rule whatever the nesting row says, and treats a host
// stack overflow as a host fault. MUST equal xchain-vm LINT_SYNTAX_DEPTH_ACTIVATION,
// whose null is this row's UNARMED.
addGate('vm_lint_syntax_depth_heights.VM_LINT_SYNTAX_DEPTH_ACTIVATION', 'height', {
    'BTC:mainnet': 0,
    'LTC:mainnet': 0,
    'DOGE:mainnet': 0,
    'BTC:testnet': 156908,
    'LTC:testnet': 4927400,
    'DOGE:testnet': 68005165,
    testnet: UNARMED,
    regtest: 0,
});

// nested_execute_gas_sum_activation
addGate('nested_execute_gas_sum_activation.NESTED_EXECUTE_GAS_SUM_ACTIVATION', 'height', {
    'BTC:mainnet': 0,
    'LTC:mainnet': 0,
    'DOGE:mainnet': 0,
    'BTC:testnet': 156908,
    'LTC:testnet': 4927400,
    'DOGE:testnet': 68005165,
    testnet: UNARMED,
    regtest: 0,
});

// Keep one live contract delegation per (target, source, tick) slot and retire that
// delegation with the slot's final stake. Public networks stay unarmed until release.
addGate('contract_delegation_slot_bound_activation.CONTRACT_DELEGATION_SLOT_BOUND_ACTIVATION', 'height', {
    mainnet: UNARMED,
    'BTC:mainnet': UNARMED,
    'LTC:mainnet': UNARMED,
    'DOGE:mainnet': UNARMED,
    testnet: UNARMED,
    'BTC:testnet': UNARMED,
    'LTC:testnet': UNARMED,
    'DOGE:testnet': UNARMED,
    regtest: 0,
});
