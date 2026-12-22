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
 * Time table part 5 of 5: controller policy and guard transaction boundaries, owner withdraw
 * opt-in, the stake snapshot slash window, the multiround XATTEST slash exemption and the
 * readonly accessor own-key rule, DISPENSER_REFILL, and the XANCPUB publisher-pair slash rule.
 *
 * One row per protocol change, in registration order, as the argument list of
 * ProtocolChanges.addChange(name, version, mainnet_time, testnet_time,
 * regtest_time, mainnet_block, testnet_block, regtest_block).
 *
 ********************************************************************/

'use strict';

const {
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
    FILE_MULTIPART_TESTNET_TIME,
    STATE_KEY_STORABLE_MAINNET_TIME,
    STATE_KEY_STORABLE_TESTNET_TIME,
    ORDER_GET_ADDRESS_COIN_MAINNET_TIME,
    ORDER_GET_ADDRESS_COIN_TESTNET_TIME,
    STATE_VALUE_ASTRAL_ESCAPE_TESTNET_TIME,
} = require('./flag_times.js');
const { regtestTimeOverride } = require('./regtest_env.js');
const { UNARMED } = require('./core.js');

// Unset or empty arms the row from genesis, matching the decoder's regtest 0 for its exact
// integer EXPIRATION gate; a set non-negative integer arms it at that time; any other value
// (off, for a venue that runs it inert) stays UNARMED.
function exactIntegerWireRegtestTime() {
    const raw = String(process.env.EXACT_INTEGER_WIRE_FIELDS_REGTEST_TIME === undefined ? '' :
        process.env.EXACT_INTEGER_WIRE_FIELDS_REGTEST_TIME).trim();
    if (raw === '') return 0;
    return /^\d+$/.test(raw) ? parseInt(raw, 10) : UNARMED;
}

const CHANGES = [
    // EXACT_INTEGER_WIRE_FIELDS: regtest is genesis-active unless a venue sets
    // EXACT_INTEGER_WIRE_FIELDS_REGTEST_TIME.
    ['EXACT_INTEGER_WIRE_FIELDS', '0.2.0', EXACT_INTEGER_WIRE_FIELDS_MAINNET_TIME, EXACT_INTEGER_WIRE_FIELDS_TESTNET_TIME,
        exactIntegerWireRegtestTime, 0, 0, 0],
    ['ITER_SET_METER','0.2.0', ITER_SET_METER_MAINNET_TIME,
        ITER_SET_METER_TESTNET_TIME, 0, 0, 0, 0],
    ['LINT_REGEX_GROUP_DEPTH', '0.2.0', LINT_REGEX_GROUP_DEPTH_MAINNET_TIME,
        LINT_REGEX_GROUP_DEPTH_TESTNET_TIME, 0, 0, 0, 0],
    ['LINT_TOKENIZER_COMPLETE', '0.2.0', LINT_TOKENIZER_COMPLETE_MAINNET_TIME,
        LINT_TOKENIZER_COMPLETE_TESTNET_TIME, 0, 0, 0, 0],
    ['CONTROLLER_CUSTODY_GUARD', '0.2.0', CONTROLLER_CUSTODY_GUARD_MAINNET_TIME,
        CONTROLLER_CUSTODY_GUARD_TESTNET_TIME,
        regtestTimeOverride('CONTROLLER_CUSTODY_GUARD_REGTEST_TIME'), 0, 0, 0],
    // Full source spending control for address bindings. Live networks remain unarmed until
    // the operator pins an instant; regtest is active from genesis.
    ['ADDRESS_CONTROLLER_FULL_CONTROL', '0.2.0', UNARMED, UNARMED, 0, 0, 0, 0],

    // OWNER_WITHDRAW_OPT_IN: a contract deployed at/above the flag day refuses owner
    // WITHDRAW unless its meta declares ownerWithdraw: true (actions/withdraw.js).
    // Judged against the contract's DEPLOY block, so every contract deployed before it
    // keeps its owner's recovery path. Regtest is genesis-active unless a venue sets
    // OWNER_WITHDRAW_OPT_IN_REGTEST_TIME.
    ['OWNER_WITHDRAW_OPT_IN', '0.2.0', OWNER_WITHDRAW_OPT_IN_MAINNET_TIME,
        OWNER_WITHDRAW_OPT_IN_TESTNET_TIME,
        regtestTimeOverride('OWNER_WITHDRAW_OPT_IN_REGTEST_TIME'), 0, 0, 0],
    // SLASH_XANCPUB_PUBLISHER_PAIR: an XANCPUB equivocation proof is judged as a
    // publisher-only pair (slash/resolve_slot.js): the two contents agree on scope,
    // round reference, snapshot block and amount and differ in the attested publisher.
    // Below the flag the legacy rule reads the snapshot block alone. Judged by the
    // block that carries the SLASH. Mainnet is unarmed, testnet is armed at the instant
    // in its row, and regtest is genesis-active.
    ['SLASH_XANCPUB_PUBLISHER_PAIR', '0.2.0', SLASH_XANCPUB_PUBLISHER_PAIR_MAINNET_TIME, SLASH_XANCPUB_PUBLISHER_PAIR_TESTNET_TIME, 0, 0, 0, 0],

    // STAKE_SNAPSHOT_SLASH_WINDOW: from the flag day the VM stake snapshot caps a (pubkey, tick)'s
    // mid-UNSTAKE contract_stakes rows at what its open contract_unstakes rows still hold, the
    // place SLASH debits during the activation delay (db/contracts/vm_stake_snapshot.js).
    // This also drops the stake view when a short cooldown refunds before deactivation. Without
    // the rule, released stake remains visible but unslashable for delay - cooldown - 1 blocks.
    // This rule and DELEGATION_ROTATE_IN_WINDOW below: mainnet is UNARMED, testnet is armed at
    // the instant in each row, and regtest is inert unless a venue sets the row's
    // *_REGTEST_TIME override.
    ['STAKE_SNAPSHOT_SLASH_WINDOW', '0.2.0', STAKE_SNAPSHOT_SLASH_WINDOW_MAINNET_TIME, STAKE_SNAPSHOT_SLASH_WINDOW_TESTNET_TIME,
        () => regtestTimeOverride('STAKE_SNAPSHOT_SLASH_WINDOW_REGTEST_TIME')() || UNARMED, 0, 0, 0],
    ['DELEGATION_ROTATE_IN_WINDOW', '0.2.0', DELEGATION_ROTATE_IN_WINDOW_MAINNET_TIME, DELEGATION_ROTATE_IN_WINDOW_TESTNET_TIME,
        () => regtestTimeOverride('DELEGATION_ROTATE_IN_WINDOW_REGTEST_TIME')() || UNARMED, 0, 0, 0],

    // SLASH_ATTEST_MULTIROUND_EXEMPT: an XATTEST base-leg pair is no longer slashable,
    // because honest retry rounds sign one EQUIV key with differing content
    // (slash/resolve_slot.js). Relay-leg equivocation stays slashable. Narrowing which
    // proofs burn a bond is a consensus acceptance rule, so it is gated. Mainnet is
    // unarmed until a release cut pins an instant, testnet is armed at the instant in its
    // row, and regtest is genesis-active.
    ['SLASH_ATTEST_MULTIROUND_EXEMPT', '0.2.0', SLASH_ATTEST_MULTIROUND_EXEMPT_MAINNET_TIME, SLASH_ATTEST_MULTIROUND_EXEMPT_TESTNET_TIME, 0, 0, 0, 0],

    // READONLY_ACCESSOR_OWN_KEY: mirrors xchain-vm's ACCESSOR_OWN_KEY_ACTIVATION (testnet and regtest
    // active from genesis, mainnet unarmed); a readonly accessor resolves a snapshot
    // key that names an inherited member as absent from the flag day on.
    ['READONLY_ACCESSOR_OWN_KEY', '0.2.0', READONLY_ACCESSOR_OWN_KEY_MAINNET_TIME,
        READONLY_ACCESSOR_OWN_KEY_TESTNET_TIME, 0, 0, 0, 0],
    // GATEWAY_OWN_KEY mirrors the VM gate that excludes inherited members from
    // getInputParam, getBalance and getTokenInfo. Only regtest is armed.
    ['GATEWAY_OWN_KEY', '0.2.0', GATEWAY_OWN_KEY_MAINNET_TIME,
        GATEWAY_OWN_KEY_TESTNET_TIME, 0, 0, 0, 0],
    // ATTEST_REQUEST_BYTES mirrors the VM gate that enforces the selected
    // provider's request-byte ceiling at contract call time. Only regtest is armed.
    ['ATTEST_REQUEST_BYTES', '0.2.0', ATTEST_REQUEST_BYTES_MAINNET_TIME,
        ATTEST_REQUEST_BYTES_TESTNET_TIME, 0, 0, 0, 0],
    ['APPLY_LENGTH_METER', '0.2.0', APPLY_LENGTH_METER_MAINNET_TIME,
        APPLY_LENGTH_METER_TESTNET_TIME, 0, 0, 0, 0],
    ['GAS_CEILING_SUCCESS', '0.2.0', GAS_CEILING_SUCCESS_MAINNET_TIME,
        GAS_CEILING_SUCCESS_TESTNET_TIME, 0, 0, 0, 0],
    // DISPENSER_REFILL: a refill that adds escrow consults the token's trade controller.
    // Unarmed on mainnet, armed on testnet at DISPENSER_REFILL_TESTNET_TIME, and
    // genesis-active on regtest unless a venue sets DISPENSER_REFILL_REGTEST_TIME.
    ['DISPENSER_REFILL', '0.2.0', DISPENSER_REFILL_MAINNET_TIME,
        DISPENSER_REFILL_TESTNET_TIME,
        regtestTimeOverride('DISPENSER_REFILL_REGTEST_TIME'), 0, 0, 0],

    ['STAKE_DELEGATED_SIGNING_KEY','0.2.0', STAKE_DELEGATED_SIGNING_KEY_MAINNET_TIME,
        STAKE_DELEGATED_SIGNING_KEY_TESTNET_TIME, 0, 0, 0, 0],

    // Groups sibling guards on one native-action leg under an outer savepoint.
    // It follows the custody guard on testnet, stays inert on mainnet, and is
    // genesis-active on regtest so fresh test chains exercise the corrected rule.
    ['CONTROLLER_GUARD_LEG_SAVEPOINTS', '0.2.0', 0,
        CONTROLLER_CUSTODY_GUARD_TESTNET_TIME, 0, 0, 0, 0],
    // EMISSION_DEPTH_EXECUTE_ONLY: only an EXECUTE emission stamps the incremented CALL_DEPTH;
    // other emissions keep the emitter's depth. Unarmed on mainnet and regtest; testnet is armed
    // at the instant in its row (2026-10-18T06:00Z, the v0.24.0 cut).
    ['EMISSION_DEPTH_EXECUTE_ONLY', '0.2.0', 0, 1792303200, UNARMED, 0, 0, 0],
    ['STAKE_SNAPSHOT_DECIMAL_STRINGS','0.2.0', STAKE_SNAPSHOT_DECIMAL_STRINGS_MAINNET_TIME,
        STAKE_SNAPSHOT_DECIMAL_STRINGS_TESTNET_TIME, 0, 0, 0, 0],

    // ARCHIVE_REPLAY_WRAPPER_WATERMARK: the archive replay guard's checkpoint watermark also
    // reads the wrapper chain row of each v3 archive (db/anchors getArchiveReplayWatermarks).
    // A v3 archive head row carries no checkpoint_seq, so below the flag the watermark only
    // ever sees v1 heads. Judged by the block that carries the ANCHOR. Unarmed on mainnet and
    // regtest; testnet is armed at the instant in its row (2026-10-18T06:00Z, the v0.24.0 cut).
    ['ARCHIVE_REPLAY_WRAPPER_WATERMARK', '0.2.0', 0, 1792303200, UNARMED, 0, 0, 0],

    // LEGACY_ANCHOR_REWARD_PIN: below the flag the anchor reward mint ignores the legacy
    // pin list. At or above it, a reward tuple pinned in legacy_reward_pins.json is not
    // minted again. Judged by the BTC block that derives the reward. A 2026-10-20 testnet
    // history reading found 64 attestations, latest at 1792400035, and the three pinned
    // rewards unchanged at ids 4, 5 and 6. The wired rule starts after that history.
    ['LEGACY_ANCHOR_REWARD_PIN', '0.2.0', 0, 1792454400, UNARMED, 0, 0, 0],

    // GUARD_STAKE_SNAPSHOT_DECIMAL_STRINGS: the controller-guard stake snapshot
    // (actions/execute/controller_guard.js) hands the VM decimal strings, as the primary
    // EXECUTE path does under STAKE_SNAPSHOT_DECIMAL_STRINGS. Mainnet is unarmed, testnet is
    // armed at the instant in its row, and regtest is inert unless a venue sets
    // GUARD_STAKE_SNAPSHOT_DECIMAL_STRINGS_REGTEST_TIME.
    ['GUARD_STAKE_SNAPSHOT_DECIMAL_STRINGS', '0.2.0', 0, 1792303200,
        () => regtestTimeOverride('GUARD_STAKE_SNAPSHOT_DECIMAL_STRINGS_REGTEST_TIME')() || UNARMED, 0, 0, 0],

    // HOST_CALL_BOUNDS: mirrors xchain-vm HOST_CALL_BOUNDS_ACTIVATION, judged by block time. From the
    // instant on, an emission refused at the emission cap is not charged its reservation, prepay or
    // request fee, a value that contains itself throws a catchable TypeError instead of faulting
    // out_of_stack at the gas ceiling, and a host-call argument may nest as deep as a plain
    // JSON.stringify of it. Unarmed on mainnet; testnet is armed at HOST_CALL_BOUNDS_TESTNET_TIME
    // (2026-10-18T06:00Z, the v0.24.0 cut); regtest is active from genesis.
    ['HOST_CALL_BOUNDS', '0.2.0', HOST_CALL_BOUNDS_MAINNET_TIME,
        HOST_CALL_BOUNDS_TESTNET_TIME, 0, 0, 0, 0],

    // PER_ELEMENT_METER: mirrors xchain-vm PER_ELEMENT_METER_ACTIVATION, judged by block time. From
    // the instant on, iterator-helper callbacks and yielded values, set algebra with a set-like
    // argument, String.raw segments and every key an object spread or rest copies are charged
    // per element. Unarmed on mainnet; testnet is armed at PER_ELEMENT_METER_TESTNET_TIME
    // (2026-10-18T06:00Z, the v0.24.0 cut); regtest is active from genesis.
    ['PER_ELEMENT_METER', '0.2.0', PER_ELEMENT_METER_MAINNET_TIME,
        PER_ELEMENT_METER_TESTNET_TIME, 0, 0, 0, 0],

    // STRING_RECEIVER_METER: mirrors xchain-vm STRING_RECEIVER_METER_ACTIVATION, judged by
    // block time. The corrected String receiver and alias metering stays unarmed on mainnet,
    // is armed on testnet at STRING_RECEIVER_METER_TESTNET_TIME (2026-10-20T00:00Z, the v0.25.0
    // cut), and is active from genesis on regtest.
    ['STRING_RECEIVER_METER', '0.2.0', STRING_RECEIVER_METER_MAINNET_TIME,
        STRING_RECEIVER_METER_TESTNET_TIME, 0, 0, 0, 0],

    // CALLBACK_ARGS_EXACT: an ATTEST, XCALL or binding VOTE callback runs with the argument
    // array its injector built, so a '|' inside a provider response, a callee return value or a
    // callback param stays inside its own argument. Below the flag the arguments are joined on
    // '|' and split again before the VM, which is how they ran before. Judged by the block that
    // injects the callback. Unarmed on mainnet, armed on testnet at the instant in its row
    // (2026-10-18T06:00Z, the v0.24.0 cut), and genesis-active on regtest unless a venue sets
    // CALLBACK_ARGS_EXACT_REGTEST_TIME.
    ['CALLBACK_ARGS_EXACT', '0.2.0', 0, 1792303200,
        regtestTimeOverride('CALLBACK_ARGS_EXACT_REGTEST_TIME'), 0, 0, 0],

    // STRING_RESULT_METER mirrors the VM's block-time activation table.
    ['STRING_RESULT_METER', '0.2.0', STRING_RESULT_METER_MAINNET_TIME,
        STRING_RESULT_METER_TESTNET_TIME, 0, 0, 0, 0],

    // TOSTRING_SIZE_METER mirrors the VM's block-time activation table.
    ['TOSTRING_SIZE_METER', '0.2.0', TOSTRING_SIZE_METER_MAINNET_TIME,
        TOSTRING_SIZE_METER_TESTNET_TIME, 0, 0, 0, 0],

    // ISSUE_CARET_TICK_NO_CREATE refuses token creation through a caret ^<id> TICK.
    // A rejected ISSUE (say a non-owner 'ISSUE PARENT.X') still interns its attempted
    // TICK, giving that name a dense ticker id; a later 'ISSUE ^<id>' then resolves a
    // name with no token row and lands valid, creating a token through the id form. At/
    // above the flag a caret TICK that resolves to no existing token is 'invalid: TICK
    // (unknown)'; an owner's caret edit of an existing token is untouched. Unarmed on
    // mainnet until the operator sizes the instant from the read-only per-chain count
    // of tokens created through a caret TICK; armed on testnet at the instant in its row
    // (2026-10-22T13:00Z, the v0.26.2 cut); active from genesis on regtest.
    ['ISSUE_CARET_TICK_NO_CREATE', '0.2.0', 0, 1792674000, 0, 0, 0, 0],
    // STATE_KEY_STORABLE: the twin of xchain-vm STATE_KEY_STORABLE_ACTIVATION, under which
    // StateManager.set() refuses a key contract_state.state_key cannot hold. Regtest is a
    // fixed 0 because the VM table is, and the coupling tests hold the two equal.
    ['STATE_KEY_STORABLE', '0.2.0', STATE_KEY_STORABLE_MAINNET_TIME,
        STATE_KEY_STORABLE_TESTNET_TIME, 0, 0, 0, 0],
    ['FILE_MULTIPART', '0.2.0', 0, FILE_MULTIPART_TESTNET_TIME,
        regtestTimeOverride('FILE_MULTIPART_REGTEST_TIME'), 0, 0, 0],
    // ORDER_GET_ADDRESS_COIN: a cross-chain ORDER's GET_ADDRESS must be a valid address on
    // GET_COIN's network, as a SWAP's is. Below the flag it is checked against the local
    // chain's format, which refuses a foreign payout address. Judged by the ORDER's block.
    // Unarmed on mainnet until the mainnet activation work names an instant, armed on testnet
    // at ORDER_GET_ADDRESS_COIN_TESTNET_TIME, and active from genesis on regtest.
    ['ORDER_GET_ADDRESS_COIN', '0.2.0', ORDER_GET_ADDRESS_COIN_MAINNET_TIME,
        ORDER_GET_ADDRESS_COIN_TESTNET_TIME, 0, 0, 0, 0],
    // STATE_VALUE_ASTRAL_ESCAPE: every contract_state writer stores a value's JSON text with
    // each character above U+FFFF written as its \uXXXX\uXXXX escape pair, so the utf8mb3
    // state_value column accepts it instead of halting the block (actions/execute/
    // state_value_text.js). JSON.parse gives the same value either way, and text with no such
    // character is byte-identical on both sides. Judged by the block that writes the state.
    // Unarmed on mainnet, armed on testnet at 2026-11-17T00:00Z, active from genesis on regtest.
    ['STATE_VALUE_ASTRAL_ESCAPE', '0.2.0', 0, STATE_VALUE_ASTRAL_ESCAPE_TESTNET_TIME, 0, 0, 0, 0],
];

module.exports = CHANGES;
