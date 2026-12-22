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
 * The gate-row queue: the wrapper every row part file writes into.
 *
 * This file is a whole-file byte twin copied unchanged into five consumers:
 * xchain-indexer, xchain-sync, xchain-hub, xchain-explorer and xchain-sdk.
 * The rows live in shared_rows_N.js beside it, which are whole-file twins too.
 * They hold the SHARED gate rows every consumer of this platform judges;
 * gates_N.js hold the rows no other repo twins. Every shared part file calls
 * `addGate(key, unit, table)` at column zero, with literal values only, so the
 * calls are queued here as the parts load and replayed into the registry the
 * assembler hands registerRows(); a function body around 300 rows would grow
 * past the readability limit. The common receiver name and queue module let
 * every consumer keep the complete files byte-identical, including headers,
 * queue requires, marker lines and rows. The marker-delimited body remains
 * data only so every consumer judges the same literal gate declarations.
 *
 * REGTEST ARMING. Selected rows let a regtest venue arm their regtest entry from
 * an environment variable (the modules' own resolvers document the grammar;
 * regtest_env.js carries it for the registry). The part files keep the committed
 * defaults as literal data that every consumer can copy; the registry stores
 * those committed tables and this wrapper replaces the regtest entry
 * WHEN THE ROW IS READ, from the environment as it stands at that moment. A
 * module reading its table at require time therefore sees what its own
 * literal saw (a test that sets the variable and re-requires the module sees
 * the new value, with no registry purge), and the fingerprint sees the
 * environment as it stands when it runs. The bare reading is the block
 * literal and the armed reading is the venue's, exactly what the fingerprint
 * pinned bare and armed before the rows moved here.
 *
 ********************************************************************/

'use strict';

const { UNARMED, UNPINNED } = require('./core.js');
const { regtestHeight } = require('./regtest_env.js');

const queued = [];
function addGate(key, unit, table) { queued.push([key, unit, table]); }

// key -> { env, label, armedHeight, keys }: the regtest entries a venue arms.
const REGTEST_ARMING = {
    'anchor_row_root_activation.ANCHOR_ROW_ROOT_ACTIVATION':
        { env: 'XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION', label: 'ANCHOR ROW ROOT', armedHeight: 0, keys: ['regtest'] },
    'anchor_fold_activation.ANCHOR_FOLD_ACTIVATION':
        { env: 'XC_ANCHOR_FOLD_REGTEST_ACTIVATION', label: 'ANCHOR FOLD', armedHeight: 0, keys: ['regtest'] },
    'archive_section_verdict_activation.ARCHIVE_SECTION_VERDICT_STATE_HASH_ACTIVATION':
        { env: 'XC_ANCHOR_FOLD_REGTEST_ACTIVATION', label: 'ANCHOR FOLD', armedHeight: 0, keys: ['regtest'] },
    'anchor_bundle_order_activation.ANCHOR_BUNDLE_ORDER_ACTIVATION':
        { env: 'XC_ANCHOR_STAKE_REGTEST_ACTIVATION', label: 'ANCHOR STAKE', armedHeight: 0, keys: ['regtest'] },
    'archive_match_count_activation.ARCHIVE_MATCH_COUNT_ACTIVATION':
        { env: 'XC_ANCHOR_STAKE_REGTEST_ACTIVATION', label: 'ANCHOR STAKE', armedHeight: 0, keys: ['regtest'] },
    'stake_weight_collation_activation.STAKE_WEIGHT_COLLATION_ACTIVATION':
        { env: 'XC_ANCHOR_STAKE_REGTEST_ACTIVATION', label: 'ANCHOR STAKE', armedHeight: 0, keys: ['regtest'] },
    'slash_grid_activation.SLASH_GRID_ACTIVATION':
        { env: 'XC_ANCHOR_SLASH_REGTEST_ACTIVATION', label: 'ANCHOR SLASH', armedHeight: 0, keys: ['regtest'] },
    'slash_ledger_consolidation_activation.SLASH_LEDGER_CONSOLIDATION_ACTIVATION':
        { env: 'XC_ANCHOR_SLASH_REGTEST_ACTIVATION', label: 'ANCHOR SLASH', armedHeight: 0, keys: ['regtest'] },
    'rollcall_activation.ROLLCALL_ACTIVATION':
        { env: 'XC_ROLLCALL_REGTEST_ACTIVATION', label: 'ROLLCALL', armedHeight: 0, keys: ['regtest'] },
    'rollcall_gates_activation.ROLLCALL_GATES_ACTIVATION':
        { env: 'XC_ROLLCALL_GATES_REGTEST_ACTIVATION', label: 'ROLLCALL gates', armedHeight: 0, keys: ['regtest'] },
    'mirror_admission_activation.MIRROR_ADMISSION_ACTIVATION':
        { env: 'XC_MIRROR_ADMISSION_ACTIVATION', label: 'MIRROR ADMISSION', armedHeight: 0,
          keys: ['BTC:regtest', 'LTC:regtest', 'DOGE:regtest'] },
    'mirror_admission_activation.MIRROR_ADMISSION_CONSUMER_ACTIVATION':
        { env: 'XC_MIRROR_ADMISSION_ACTIVATION', label: 'MIRROR ADMISSION', armedHeight: 0,
          keys: ['BTC:regtest', 'LTC:regtest', 'DOGE:regtest'] },
    'anchor_reward_activation.ANCHOR_ATTEST_BARRIER_ACTIVATION':
        { env: 'XC_MIRROR_ADMISSION_ACTIVATION', label: 'MIRROR ADMISSION', armedHeight: 0, keys: ['regtest'] },
    'dispenser_send_amount_compare_activation.DISPENSER_SEND_AMOUNT_COMPARE_ACTIVATION':
        { env: 'XC_AMOUNTS_PRICE_REGTEST_ACTIVATION', label: 'AMOUNTS PRICE', armedHeight: 0, keys: ['regtest'] },
    'price_fee_batch_landed_activation.PRICE_FEE_BATCH_LANDED_ACTIVATION':
        { env: 'XC_AMOUNTS_PRICE_REGTEST_ACTIVATION', label: 'AMOUNTS PRICE', armedHeight: 0, keys: ['regtest'] },
    'amount_representability_activation.AMOUNT_REPRESENTABILITY_ACTIVATION':
        { env: 'XC_AMOUNTS_PRICE_REGTEST_TIME', label: 'AMOUNTS PRICE TIME', armedHeight: 0, keys: ['regtest'] },
    'vote_callback_binding_activation.VOTE_CALLBACK_BINDING_REQUIRES_USABLE_METHOD':
        { env: 'XC_CONTRACTS_REGTEST_ACTIVATION', label: 'CONTRACTS', armedHeight: 0, keys: ['regtest'] },
    'list_owner_activation.LIST_OWNER_ACTIVATION':
        { env: 'XC_LISTS_MARKET_REGTEST_ACTIVATION', label: 'LISTS MARKET', armedHeight: 0, keys: ['regtest'] },
    'empty_allow_list_denies_activation.EMPTY_ALLOW_LIST_DENIES':
        { env: 'XC_LISTS_MARKET_REGTEST_ACTIVATION', label: 'LISTS MARKET', armedHeight: 0, keys: ['regtest'] },
    'swap_edit_rematch_activation.SWAP_EDIT_REMATCH_ACTIVATION':
        { env: 'XC_LISTS_MARKET_REGTEST_ACTIVATION', label: 'LISTS MARKET', armedHeight: 0, keys: ['regtest'] },
    'token_gate_list_at_block.TOKEN_GATE_LIST_AT_BLOCK':
        { env: 'XC_LISTS_MARKET_REGTEST_ACTIVATION', label: 'LISTS MARKET', armedHeight: 0, keys: ['regtest'] },
    'list_reference_validity_activation.LIST_REFERENCE_REQUIRES_VALID_LIST':
        { env: 'XC_LISTS_MARKET_REGTEST_ACTIVATION', label: 'LISTS MARKET', armedHeight: 0, keys: ['regtest'] },
    'list_head_follows_edit_chain.LIST_HEAD_FOLLOWS_EDIT_CHAIN':
        { env: 'XC_LISTS_MARKET_REGTEST_ACTIVATION', label: 'LISTS MARKET', armedHeight: 0, keys: ['regtest'] },
    'order_swap_maker_policy_admission.ORDER_SWAP_MAKER_POLICY_ADMISSION':
        { env: 'XC_LISTS_MARKET_REGTEST_ACTIVATION', label: 'LISTS MARKET', armedHeight: 0, keys: ['regtest'] },
    'order_swap_payout_policy_activation.ORDER_SWAP_PAYOUT_POLICY_PER_TOKEN':
        { env: 'XC_LISTS_MARKET_REGTEST_ACTIVATION', label: 'LISTS MARKET', armedHeight: 0, keys: ['regtest'] },
    'issue_policy_list_detach.ISSUE_POLICY_LIST_DETACH':
        { env: 'XC_LISTS_MARKET_REGTEST_ACTIVATION', label: 'LISTS MARKET', armedHeight: 0, keys: ['regtest'] },
    'bridge_policy_detach_activation.BRIDGE_POLICY_DETACH':
        { env: 'XC_LISTS_MARKET_REGTEST_ACTIVATION', label: 'LISTS MARKET', armedHeight: 0, keys: ['regtest'] },
    'callback_compensation_activation.CALLBACK_COMPENSATES_EVERY_DEBITED_HOLDER':
        { env: 'XC_LISTS_MARKET_REGTEST_ACTIVATION', label: 'LISTS MARKET', armedHeight: 0, keys: ['regtest'] },
    'dispenser_settlement_price_activation.DISPENSER_SETTLEMENT_PRICE_ACTIVATION':
        { env: 'XC_LISTS_MARKET_REGTEST_TIME', label: 'LISTS MARKET TIME', armedHeight: 0, keys: ['regtest'] },
    'dispenser_freshness_proven_use_activation.DISPENSER_FRESHNESS_PROVEN_USE_ACTIVATION':
        { env: 'XC_LISTS_MARKET_REGTEST_TIME', label: 'LISTS MARKET TIME', armedHeight: 0, keys: ['regtest'] },
    'list_edit_remove_activation.LIST_EDIT_REMOVE_ACTIVATION':
        { env: 'XC_LISTS_MARKET_REGTEST_TIME', label: 'LISTS MARKET TIME', armedHeight: 0, keys: ['regtest'] },
    'remote_token_admission_activation.REMOTE_TOKEN_ADMISSION_ACTIVATION':
        { env: 'XC_REMOTE_TOKEN_ADMISSION_REGTEST_ACTIVATION', label: 'REMOTE TOKEN ADMISSION', armedHeight: 0, keys: ['regtest'] },
    'pass_progress_retirement_activation.PASS_PROGRESS_RETIREMENT_ACTIVATION':
        { env: 'XC_PASS_PROGRESS_RETIREMENT_REGTEST_ACTIVATION', label: 'PASS PROGRESS RETIREMENT', armedHeight: 0, keys: ['regtest'] },
    'slash_historical_set_activation.SLASH_HISTORICAL_SET_ACTIVATION':
        { env: 'XC_SLASH_HISTORICAL_SET_REGTEST_ACTIVATION', label: 'SLASH HISTORICAL SET', armedHeight: 0, keys: ['regtest'] },
    'anchor_reward_copy_selection_activation.ANCHOR_REWARD_COPY_SELECTION_ACTIVATION':
        { env: 'XC_ANCHOR_REWARD_COPY_SELECTION_REGTEST_ACTIVATION', label: 'ANCHOR REWARD COPY SELECTION', armedHeight: 0, keys: ['regtest'] },
    'token_supply_representation_activation.TOKEN_SUPPLY_REPRESENTATION_ACTIVATION':
        { env: 'XC_TOKEN_SUPPLY_REPRESENTATION_REGTEST_ACTIVATION', label: 'TOKEN SUPPLY REPRESENTATION', armedHeight: 0, keys: ['regtest'] },
    'dispenser_fiat_pricing_activation.DISPENSER_FIAT_PRICING_ACTIVATION':
        { env: 'XC_DISPENSER_FIAT_PRICING_REGTEST_ACTIVATION', label: 'DISPENSER FIAT PRICING', armedHeight: 0, keys: ['regtest'] },
    'bridge_policy_apply_order_activation.BRIDGE_POLICY_APPLY_ORDER_ACTIVATION':
        { env: 'XC_BRIDGE_POLICY_APPLY_ORDER_REGTEST_ACTIVATION', label: 'BRIDGE POLICY APPLY ORDER', armedHeight: 0, keys: ['regtest'] },
    'vm_emission_amount_format_activation.VM_EMISSION_AMOUNT_FORMAT_ACTIVATION':
        { env: 'XC_VM_EMISSION_AMOUNT_FORMAT_REGTEST_ACTIVATION', label: 'VM EMISSION AMOUNT FORMAT', armedHeight: 0, keys: ['regtest'] },
    'execute_fee_cap_activation.EXECUTE_FEE_CAP_ACTIVATION':
        { env: 'XC_EXECUTE_FEE_CAP_REGTEST_ACTIVATION', label: 'EXECUTE FEE CAP', armedHeight: 0, keys: ['regtest'] },
    'execute_native_metered_gas_activation.EXECUTE_NATIVE_METERED_GAS_ACTIVATION':
        { env: 'XC_EXECUTE_NATIVE_METERED_GAS_REGTEST_ACTIVATION', label: 'EXECUTE NATIVE METERED GAS', armedHeight: 0, keys: ['regtest'] },
    'vote_v3_tick_existence_activation.VOTE_V3_TICK_EXISTENCE_ACTIVATION':
        { env: 'XC_VOTE_V3_TICK_EXISTENCE_REGTEST_ACTIVATION', label: 'VOTE V3 TICK EXISTENCE', armedHeight: 0, keys: ['regtest'] },
    'match_origin_open_activation.MATCH_ORIGIN_OPEN_ACTIVATION':
        { env: 'XC_MATCH_ORIGIN_OPEN_REGTEST_ACTIVATION', label: 'MATCH ORIGIN OPEN', armedHeight: 0, keys: ['regtest'] },
    'match_equal_price_oldest_first_activation.MATCH_EQUAL_PRICE_OLDEST_FIRST':
        { env: 'XC_MATCH_EQUAL_PRICE_OLDEST_FIRST_REGTEST_ACTIVATION', label: 'MATCH EQUAL PRICE OLDEST FIRST', armedHeight: 0, keys: ['regtest'] },
    'reassemble_chunk_parent_status_activation.REASSEMBLE_CHUNK_PARENT_STATUS_ACTIVATION':
        { env: 'XC_REASSEMBLE_CHUNK_PARENT_STATUS_REGTEST_ACTIVATION', label: 'REASSEMBLE CHUNK PARENT STATUS', armedHeight: 0, keys: ['regtest'] },
    'unstake_delegated_row_journal_activation.UNSTAKE_DELEGATED_ROW_JOURNAL_ACTIVATION':
        { env: 'XC_UNSTAKE_DELEGATED_ROW_JOURNAL_REGTEST_ACTIVATION', label: 'UNSTAKE DELEGATED ROW JOURNAL', armedHeight: 0, keys: ['regtest'] },
    'anchor_checkpoint_seq_bind_activation.ANCHOR_CHECKPOINT_SEQ_BIND_ACTIVATION':
        { env: 'XC_ANCHOR_CHECKPOINT_SEQ_BIND_REGTEST_ACTIVATION', label: 'ANCHOR CHECKPOINT SEQ BIND', armedHeight: 0, keys: ['regtest'] },
    'dividend_empty_allow_list_denies_activation.DIVIDEND_EMPTY_ALLOW_LIST_DENIES_ACTIVATION':
        { env: 'XC_DIVIDEND_EMPTY_ALLOW_LIST_DENIES_REGTEST_ACTIVATION', label: 'DIVIDEND EMPTY ALLOW LIST DENIES', armedHeight: 0, keys: ['regtest'] },
    'airdrop_zero_legs_omitted_activation.AIRDROP_ZERO_LEGS_OMITTED_ACTIVATION':
        { env: 'XC_AIRDROP_ZERO_LEGS_OMITTED_REGTEST_ACTIVATION', label: 'AIRDROP ZERO LEGS OMITTED', armedHeight: 0, keys: ['regtest'] },
    'tick_normalize_activation.TICK_NORMALIZE_ACTIVATION':
        { env: 'XC_TICK_NORMALIZE_REGTEST_ACTIVATION', label: 'TICK NORMALIZE', armedHeight: 0, keys: ['regtest'] },
    'attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_ACTIVATION':
        { env: 'XC_ATTEST_CHAIN_RESPONSE_REGTEST_ACTIVATION', label: 'ATTEST CHAIN RESPONSE', armedHeight: 0, keys: ['regtest'] },
};

// env name -> its reader. Each variable is read BY NAME, once, here: the
// documentation coverage gate resolves `env.NAME` to a doc row and counts a
// computed `env[name]` as a blind spot it ratchets, so the rule's `env` string
// (kept for the warning text) selects a reader instead of indexing the object.
// A rule naming a variable with no reader here is a defect, not an inert row.
const ENV_READERS = {
    XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION: (env) => env.XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION,
    XC_ANCHOR_FOLD_REGTEST_ACTIVATION:    (env) => env.XC_ANCHOR_FOLD_REGTEST_ACTIVATION,
    XC_ANCHOR_STAKE_REGTEST_ACTIVATION:   (env) => env.XC_ANCHOR_STAKE_REGTEST_ACTIVATION,
    XC_ANCHOR_SLASH_REGTEST_ACTIVATION:   (env) => env.XC_ANCHOR_SLASH_REGTEST_ACTIVATION,
    XC_ROLLCALL_REGTEST_ACTIVATION:       (env) => env.XC_ROLLCALL_REGTEST_ACTIVATION,
    XC_ROLLCALL_GATES_REGTEST_ACTIVATION: (env) => env.XC_ROLLCALL_GATES_REGTEST_ACTIVATION,
    XC_MIRROR_ADMISSION_ACTIVATION:       (env) => env.XC_MIRROR_ADMISSION_ACTIVATION,
    XC_AMOUNTS_PRICE_REGTEST_ACTIVATION:  (env) => env.XC_AMOUNTS_PRICE_REGTEST_ACTIVATION,
    XC_AMOUNTS_PRICE_REGTEST_TIME:        (env) => env.XC_AMOUNTS_PRICE_REGTEST_TIME,
    XC_CONTRACTS_REGTEST_ACTIVATION:      (env) => env.XC_CONTRACTS_REGTEST_ACTIVATION,
    XC_LISTS_MARKET_REGTEST_ACTIVATION:   (env) => env.XC_LISTS_MARKET_REGTEST_ACTIVATION,
    XC_LISTS_MARKET_REGTEST_TIME:         (env) => env.XC_LISTS_MARKET_REGTEST_TIME,
    XC_REMOTE_TOKEN_ADMISSION_REGTEST_ACTIVATION: (env) => env.XC_REMOTE_TOKEN_ADMISSION_REGTEST_ACTIVATION,
    XC_PASS_PROGRESS_RETIREMENT_REGTEST_ACTIVATION: (env) => env.XC_PASS_PROGRESS_RETIREMENT_REGTEST_ACTIVATION,
    XC_SLASH_HISTORICAL_SET_REGTEST_ACTIVATION: (env) => env.XC_SLASH_HISTORICAL_SET_REGTEST_ACTIVATION,
    XC_ANCHOR_REWARD_COPY_SELECTION_REGTEST_ACTIVATION: (env) => env.XC_ANCHOR_REWARD_COPY_SELECTION_REGTEST_ACTIVATION,
    XC_TOKEN_SUPPLY_REPRESENTATION_REGTEST_ACTIVATION: (env) => env.XC_TOKEN_SUPPLY_REPRESENTATION_REGTEST_ACTIVATION,
    XC_DISPENSER_FIAT_PRICING_REGTEST_ACTIVATION: (env) => env.XC_DISPENSER_FIAT_PRICING_REGTEST_ACTIVATION,
    XC_BRIDGE_POLICY_APPLY_ORDER_REGTEST_ACTIVATION: (env) => env.XC_BRIDGE_POLICY_APPLY_ORDER_REGTEST_ACTIVATION,
    XC_VM_EMISSION_AMOUNT_FORMAT_REGTEST_ACTIVATION: (env) => env.XC_VM_EMISSION_AMOUNT_FORMAT_REGTEST_ACTIVATION,
    XC_EXECUTE_FEE_CAP_REGTEST_ACTIVATION: (env) => env.XC_EXECUTE_FEE_CAP_REGTEST_ACTIVATION,
    XC_EXECUTE_NATIVE_METERED_GAS_REGTEST_ACTIVATION: (env) => env.XC_EXECUTE_NATIVE_METERED_GAS_REGTEST_ACTIVATION,
    XC_VOTE_V3_TICK_EXISTENCE_REGTEST_ACTIVATION: (env) => env.XC_VOTE_V3_TICK_EXISTENCE_REGTEST_ACTIVATION,
    XC_MATCH_ORIGIN_OPEN_REGTEST_ACTIVATION: (env) => env.XC_MATCH_ORIGIN_OPEN_REGTEST_ACTIVATION,
    XC_MATCH_EQUAL_PRICE_OLDEST_FIRST_REGTEST_ACTIVATION: (env) => env.XC_MATCH_EQUAL_PRICE_OLDEST_FIRST_REGTEST_ACTIVATION,
    XC_REASSEMBLE_CHUNK_PARENT_STATUS_REGTEST_ACTIVATION: (env) => env.XC_REASSEMBLE_CHUNK_PARENT_STATUS_REGTEST_ACTIVATION,
    XC_UNSTAKE_DELEGATED_ROW_JOURNAL_REGTEST_ACTIVATION: (env) => env.XC_UNSTAKE_DELEGATED_ROW_JOURNAL_REGTEST_ACTIVATION,
    XC_ANCHOR_CHECKPOINT_SEQ_BIND_REGTEST_ACTIVATION: (env) => env.XC_ANCHOR_CHECKPOINT_SEQ_BIND_REGTEST_ACTIVATION,
    XC_DIVIDEND_EMPTY_ALLOW_LIST_DENIES_REGTEST_ACTIVATION: (env) => env.XC_DIVIDEND_EMPTY_ALLOW_LIST_DENIES_REGTEST_ACTIVATION,
    XC_AIRDROP_ZERO_LEGS_OMITTED_REGTEST_ACTIVATION: (env) => env.XC_AIRDROP_ZERO_LEGS_OMITTED_REGTEST_ACTIVATION,
    XC_TICK_NORMALIZE_REGTEST_ACTIVATION: (env) => env.XC_TICK_NORMALIZE_REGTEST_ACTIVATION,
    XC_ATTEST_CHAIN_RESPONSE_REGTEST_ACTIVATION: (env) => env.XC_ATTEST_CHAIN_RESPONSE_REGTEST_ACTIVATION,
};

// The raw value of the rule's env variable, through its named reader.
function readRuleEnv(rule, env) {
    const read = ENV_READERS[rule.env];
    if (!read) throw new Error('REGTEST_ARMING names ' + rule.env + ' but ENV_READERS has no reader for it');
    return read(env);
}

// The table with its regtest entries armed from `raw`, one env variable's
// value, or the table itself when the venue named nothing (an unset or refused
// value leaves the committed entry in place). Frozen like the committed row it stands for.
function armed(rule, table, raw) {
    const height = regtestHeight(raw, rule.armedHeight, rule.label, rule.env);
    if (height === null) return table;
    const out = Object.assign({}, table);
    for (const k of rule.keys) out[k] = height;
    return Object.freeze(out);
}

// The read overlay: `env` is read at every call, so it follows the process
// environment as it changes, and the result is cached per key against the raw
// string it was armed from, so a refused value warns once per value and a
// steady environment costs one property read per get().
function regtestArming(env) {
    const cache = new Map();
    return function armAtRead(key, table) {
        const rule = REGTEST_ARMING[key];
        if (!rule) return table;
        const raw = readRuleEnv(rule, env);
        const hit = cache.get(key);
        if (hit && hit.raw === raw) return hit.value;
        const value = armed(rule, table, raw);
        cache.set(key, { raw, value });
        return value;
    };
}

/**
 * Registers every queued row into `registry`, in part-file order, as the block
 * commits it, and installs the read overlay that arms the regtest entries from
 * `env` at the time of each read.
 * @param {{addGate: Function, setReadOverlay: Function}} registry
 * @param {object} env  the process environment (the assembler passes it), or
 *                      a stand-in; read by reference, never copied
 */
function registerRows(registry, env) {
    if (env === null || typeof env !== 'object') throw new Error('registerRows: env must be the environment object to arm from');
    for (const [key, unit, table] of queued) registry.addGate(key, unit, table);
    registry.setReadOverlay(regtestArming(env));
}

module.exports = { addGate, UNARMED, UNPINNED, registerRows, REGTEST_ARMING };
