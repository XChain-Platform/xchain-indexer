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
 * Indexer-only registry rows, part 7, registered in order after gates_6.js.
 * Append new rows here while the file remains within the size limit.
 *
 ********************************************************************/

'use strict';

const { addGate, UNARMED, UNPINNED } = require('./shared_rows.js');

// Require a signing-key ownership proof on actions that claim a new key.
addGate('stake_key_proof_activation.STAKE_KEY_PROOF_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165450,
    'LTC:testnet': 5155700,
    'DOGE:testnet': 68153400,
    testnet: 165450,
    regtest: 0,
});
// The five rows below arm mainnet for 1.0.2 at BTC 981500, with LTC 3235500 and DOGE
// 6512500 at the same instant (each tip plus 2405 BTC blocks at 144, 576 and 1440 a
// day), so every indexer records a boundary still ahead of its own tip.

// Testnet arms the same five rows at BTC 166300, LTC 5162100 and DOGE 68166900, sized
// 2026-12-09 from the testnet tips so none arms before 2026-12-11T04:00Z. BTC clears the
// fastest 6 h window (tip 165701 at 17:29Z, 10.1 blocks per hour, about 166050 by then)
// with room for a min-difficulty burst and stays below the transaction payment height.
// DOGE sits 900 blocks above the DOGE transaction payment height below.

// Verify BTC dispatch signatures against the buried local stake snapshot. DOGE and LTC
// readers keep the declared mirror label; their keys set only the recorded boundary.
addGate('dispatch_quorum.DISPATCH_SNAPSHOT_BURIAL_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': 166300,
    'LTC:testnet': 5162100,
    'DOGE:testnet': 68166900,
    testnet: UNARMED,
    regtest: 0,
});

// Consume assembled chunk groups once and validate their decoded-byte fees before VM
// admission. Read at the processing chain's own block index.
addGate('deploy_chunk_group_activation.DEPLOY_CHUNK_GROUP_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': 166300,
    'LTC:testnet': 5162100,
    'DOGE:testnet': 68166900,
    testnet: UNARMED,
    regtest: 0,
});

// Bind digest-bearing archive wrappers to their decompressed JSON, read at the wrapper's
// BTC snapshot on every chain; the LTC and DOGE keys set only the recorded boundary.
addGate('archive_body_digest_activation.ARCHIVE_BODY_DIGEST_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': 166300,
    'LTC:testnet': 5162100,
    'DOGE:testnet': 68166900,
    testnet: UNARMED,
    regtest: 0,
});

// Bound synthetic order, swap and dispenser expiries processed in one block.
addGate('protocol/constants.ORDER_EXPIRY_MAX_PER_BLOCK', 'constant', 25);

// Activate the deterministic expiry prefix, read at the processing chain's own block index.
addGate('order_expiry_cap_activation.ORDER_EXPIRY_CAP_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': 166300,
    'LTC:testnet': 5162100,
    'DOGE:testnet': 68166900,
    testnet: UNARMED,
    regtest: 0,
});

// Carry the signed admission map when a higher-generation bridge transfer revives, read
// at the BTC snapshot on every chain; the LTC and DOGE keys set only the recorded boundary.
addGate('bridge_revive_admission.BRIDGE_REVIVE_ADMISSION_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': 166300,
    'LTC:testnet': 5162100,
    'DOGE:testnet': 68166900,
    testnet: UNARMED,
    regtest: 0,
});

// Testnet arming heights for the transaction payment gate, one per chain. Each is a future
// height at the tips read on 2026-12-09, so a testnet indexer boots 1.0.2 with the boundary
// still ahead of its tip. The LTC value is the owner's pick from the tip of 5128123, where the
// 2026-12-09 block-time windows ran 20 s (last 10000 blocks) to 460 s (last 100 blocks) per block.
// The DOGE value clears 2026-12-11T04:00Z under the higher of two rules: the fastest 6 h
// window (tip 68153315 at 17:31Z, 291.5 blocks per hour) reaches about 68163367 by then,
// and a fixed 10.4 s per block from tip 68152946 at 15:47Z reaches 68165483.
// The owner confirms or moves these here and nowhere else.
const TRANSACTION_PAYMENT_TESTNET_HEIGHTS = {
    BTC: 166800,
    LTC: 5132500,
    DOGE: 68166000,
};

// Expose deposits made by the execution's true source earlier in its transaction
// as a read-only VM payment context. Read at the processing chain's own block index,
// so mainnet arms for 1.0.2 at BTC 981500 with LTC 3235500 and DOGE 6512500 at the
// same instant, each boundary still ahead of its own chain's tip. Testnet arms per chain
// at the heights above; the bare testnet entry changes from 0 to UNARMED so no other testnet
// coin reads the gate, and regtest is active from genesis.
addGate('transaction_payment_activation.TRANSACTION_PAYMENT_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': TRANSACTION_PAYMENT_TESTNET_HEIGHTS.BTC,
    'LTC:testnet': TRANSACTION_PAYMENT_TESTNET_HEIGHTS.LTC,
    'DOGE:testnet': TRANSACTION_PAYMENT_TESTNET_HEIGHTS.DOGE,
    testnet: UNARMED,
    regtest: 0,
});

// Pay a fulfilled ATTEST fee to the request's widened responsible set, never to the
// signer subset one hub delivered. Read at the request's own block; only BTC computes
// a responsible set, so the LTC and DOGE keys set only the recorded boundary.
addGate('attest_responsible_pay_activation.ATTEST_RESPONSIBLE_PAY_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': 166300,
    'LTC:testnet': 5162100,
    'DOGE:testnet': 68166900,
    testnet: UNARMED,
    regtest: 0,
});

// Read the stale-replay anchor statuses as node-class verdicts, not evidence, when the
// anchor reward proof binds a DOGE anchor row. Read at the BTC block that derives the reward;
// the LTC and DOGE keys set only the recorded boundary, at the 1.0.2 testnet heights.
addGate('anchor_replay_status_node_class_activation.ANCHOR_REPLAY_STATUS_NODE_CLASS_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': 166300,
    'LTC:testnet': 5162100,
    'DOGE:testnet': 68166900,
    testnet: UNARMED,
    regtest: 0,
});

// Cap the ledger keys one SEND, AIRDROP, DIVIDEND or SWEEP touches, and one BATCH's SEND legs.
// Keep only released testnet history; mainnet never armed and LTC testnet never reached its boundary.
addGate('touched_key_cap_activation.TOUCHED_KEY_CAP_ACTIVATION', 'height', {
    mainnet: UNPINNED,
    'BTC:mainnet': UNPINNED,
    'LTC:mainnet': UNPINNED,
    'DOGE:mainnet': UNPINNED,
    'BTC:testnet': 166300,
    'LTC:testnet': UNPINNED,
    'DOGE:testnet': 68166900,
    testnet: UNARMED,
    regtest: 0,
});
addGate('touched_key_cap_activation.MAX_TOUCHED_KEYS_PER_TX', 'constant', 1000);

// End the released BTC and DOGE testnet cap intervals at future boundaries.
// Preserve regtest block zero while leaving later blocks uncapped.
addGate('touched_key_cap_deactivation.TOUCHED_KEY_CAP_DEACTIVATION', 'height', {
    mainnet: UNPINNED,
    'BTC:mainnet': UNPINNED,
    'LTC:mainnet': UNPINNED,
    'DOGE:mainnet': UNPINNED,
    'BTC:testnet': 167500,
    'LTC:testnet': UNPINNED,
    'DOGE:testnet': 68199700,
    testnet: UNARMED,
    regtest: 1,
});

// Keep malformed SEND destinations on the bulk path at the released 1.0.2 heights.
addGate('malformed_send_bulk_activation.MALFORMED_SEND_BULK_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': 166300,
    'LTC:testnet': 5162100,
    'DOGE:testnet': 68166900,
    testnet: UNARMED,
    regtest: 0,
});

// Merge staged credits, debits and escrows by their stored tick and address ids, so two
// spellings of one token or address land in one row. Read at the chain's own v1.0.13 height.
addGate('ledger_key_merge_activation.LEDGER_KEY_MERGE_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// Replay valid ISSUE rows from their actions record even when no transaction carried the
// action. This makes synthetic ownership transfers and injected ISSUE actions visible to
// owner checks and rollback rebuilds. Public chains use the v1.0.13 heights.
addGate('issue_no_tx_replay_activation.ISSUE_NO_TX_REPLAY_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// Charge a GAS-paying DEPLOY whose constructor reached the VM and then failed. The debit
// is capped at the source's held GAS; pre-VM rejections and native-fee deployments keep
// their prior settlement. Read at the processing chain's own block index.
addGate('deploy_failed_run_fee_activation.DEPLOY_FAILED_RUN_FEE_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// Refuse a SEND leg, top-level or in a BATCH, with no TICK, AMOUNT or DESTINATION, and a
// contract-emitted leg with an empty DESTINATION. Read at the chain's own v1.0.13 height.
addGate('send_required_fields_activation.SEND_REQUIRED_FIELDS_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// PRICE batch admission tightening: from this height a coin pushes a PRICE batch to the hub only
// if it is in the network's price_fee_batch_landed_activation set. Read per coin at its block
// index at the chain's v1.0.13 height.
addGate('price_batch_admission_activation.PRICE_BATCH_ADMISSION_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// Bind the strict landed read of a block on the median of that block's stamp and the ten
// below it, kept under the block's clock (db/prices/landed_median_bound.js). Read at the
// block's own index; a median-time network's clock already meets it.
addGate('price_landed_median_bound_activation.PRICE_LANDED_MEDIAN_BOUND_ACTIVATION', 'height', {
    mainnet: UNARMED,
    testnet: UNARMED,
    regtest: 0,
});

// Restrict mainnet validator qualification to the launch signing keys from BTC genesis.
addGate('launch_validator_set.LAUNCH_VALIDATOR_SET_ACTIVATION', 'height', {
    mainnet: 980200,
    testnet: UNPINNED,
    regtest: UNPINNED,
});

// Lift the launch restriction at the height named by a future release.
addGate('launch_validator_set.LAUNCH_VALIDATOR_SET_LIFT_HEIGHT', 'height', {
    mainnet: UNARMED,
    testnet: 0,
    regtest: 0,
});

addGate('launch_validator_set.MAINNET_LAUNCH_VALIDATOR_PUBKEYS', 'constant', [
    '61bbd679551e9c61e5a60efb21cb4014b26d4d58f331687c1f436b1604278bb3',
    '561d8500315b6b6d08d43008bd53b63362f7bf8e29d8a84a7cca4d13df1cda82',
    '3e57aea273a4dd4b8a437b5adc063a30430c5690f43f549d38051e04f20e2a3c',
    '7c5bc075de5a401873efc349696d8d448e37430d3d4b0a0b5e0cee4a50d53005',
    '7c0ed53b32fde969a44e03e6538f95994de32c27ecdb69409a287e5e3026ca36',
]);

// Cap settled deployment fees at available GAS after constructor and carrier debits.
addGate('deploy_fee_cap_activation.DEPLOY_FEE_CAP_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// Accept the protocol fee from an XCHAIN balance wherever XCHAIN exists; 0 covers a chain added later.
// Set each public boundary from the release start-block source.
addGate('xchain_fee_mode_all_chains_activation.XCHAIN_FEE_MODE_ALL_CHAINS_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:mainnet': 982743,
    'LTC:mainnet': 3240640,
    'DOGE:mainnet': 6523921,
    testnet: 0,
    'BTC:testnet': 169647,
    'LTC:testnet': 5207211,
    'DOGE:testnet': 68227557,
    regtest: 0,
});

// Share the running amount and guard-fee balance across SEND and DESTROY legs.
addGate('guard_gas_single_view_activation.GUARD_GAS_SINGLE_VIEW_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// Invalidate transaction memos after a savepoint rollback at the v1.0.13 processing height.
addGate('savepoint_cache_invalidation_activation.SAVEPOINT_CACHE_INVALIDATION_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// Return a completed order's unused GIVE escrow to its source.
addGate('order_complete_residual_refund_activation.ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// Settle a local ORDER match at the indexed candidate's price.
addGate('order_match_waiting_price_activation.ORDER_MATCH_WAITING_PRICE_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});
// Scope bridge escrow reads through action blocks so synthetic releases are included.
addGate('bridge_escrow_release_scope_activation.BRIDGE_ESCROW_RELEASE_SCOPE_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// Keep sleeping or list-restricted balance ticks at their source on every SWEEP route.
addGate('sweep_list_sleep_activation.SWEEP_LIST_SLEEP_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// Apply a payout tick's allow and block lists to DIVIDEND and CALLBACK sources.
addGate('source_payout_list_policy_activation.SOURCE_PAYOUT_LIST_POLICY_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// Close new cross-chain ORDER and SWAP offers on public networks. The row stays when offers reopen:
// a later row names the reopening height, so blocks between the two keep their verdicts.
addGate('cross_chain_offers_closed_activation.CROSS_CHAIN_OFFERS_CLOSED_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: UNARMED,
});

addGate('cross_chain_transfers_closed_activation.CROSS_CHAIN_TRANSFERS_CLOSED_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: UNARMED,
});

addGate('attest_contract_request_refusal_activation.ATTEST_CONTRACT_REQUEST_REFUSAL_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// Bound contract work and close creation of asynchronous work that cannot share that
// bound. Legacy poll callbacks become terminal without executing at this height.
addGate('contract_work_limit_activation.CONTRACT_WORK_LIMIT_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});

// Keep bulk handlers closed to contracts until bounded state access permits reopening them.
// Wallet actions do not use this row.
addGate('contract_bulk_emission_refusal_activation.CONTRACT_BULK_EMISSION_REFUSAL_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});
