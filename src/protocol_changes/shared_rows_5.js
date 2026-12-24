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
 * The SHARED block, part 5 of 6: token_policy_activation to
 * xchain_bridge_activation, then anchor_fold_activation,
 * archive_rollcall_presence_activation and archive_section_verdict_activation
 *
 * This file is a whole-file byte twin copied unchanged into five consumers:
 * xchain-indexer, xchain-sync, xchain-hub, xchain-explorer and xchain-sdk.
 * The identical bytes include the header, queue require, markers and rows.
 * Between the markers may live `addGate(key, unit, table)` calls with LITERAL
 * values (a table, a number, a string or literals joined by +, a RegExp, an
 * array), one call per row, at column zero, and comments. No require, no
 * computed value, nothing from outside the block but addGate, UNARMED and
 * UNPINNED. A regtest entry a venue arms from its environment is written
 * UNPINNED here and armed by the wrapper at registration (shared_rows.js), so
 * the marker-delimited body stays data.
 *
 * Rows are grouped by module stem in alphabetical order; a stem's rows keep
 * the order the module declared them. Keys never change (I4).
 *
 ********************************************************************/

'use strict';
const { addGate, UNARMED, UNPINNED } = require('./shared_rows.js');
// SHARED-GATES BEGIN
// token_policy_activation
// TOKEN_POLICY_INHERITANCE_ACTIVATION: the height (keyed <COIN>:<network>, bare network as fallback) on the chain being
// parsed at/above which policy inheritance is in effect. Keyed on the chain's OWN
// block_index, never on a snapshot's snapshot_block or origin_block, because what it
// gates is the verdict of an action mined here.
//
// What it gates, all of it consensus-visible:
//   - the milestone-1 refusals lifted in issue.js (format 7 on a listed token; format
//     5, and a format 0 carrying lists, on a bridged token);
//   - any-coin address items in list.js and the same widening in db.isAddressSleeping;
//   - application of a mirrored policy_snapshots row on the destination, and with it
//     the in-leg barrier that holds a v5 credit until the tick has a policy;
//   - the hub engine's policy poll, so no XPOLICY row is signed below it.
//
// Below it every milestone-1 verdict stands unchanged, so the replay corpus is
// hash-identical on every chain with this code present.
//
// Mainnet is ARMED per coin at its LIST_EDIT_RESOLUTION height and each testnet chain is armed below: this rides the same MAJOR
// train as the two bridges and the operator sizes the dated instant at the cut. A
// height in the map ahead of the fleet's deploy tip is the operator's act, not a
// build's. Regtest is 0 so the e2e rail exercises the armed rule from genesis.
//
// TWO ORDERING INVARIANTS, asserted by test/unit/activationConstantsParity.test.js
// over the canonical constants.js rather than over this copy:
//   - >= TOKEN_BRIDGE_ACTIVATION per coin and network. Inheritance has nothing to inherit onto
//     before bridged copies can exist.
//   - >= LIST_EDIT_RESOLUTION_ACTIVATION per chain and network. The snapshot read
//     resolves a list AS OF origin_block through getListAtBlock, which walks the edit
//     chain; below that gate the legacy create-index read runs and the membership the
//     federation signs would not be the membership the chain actually held.
addGate('token_policy_activation.TOKEN_POLICY_INHERITANCE_ACTIVATION', 'height', {
    'BTC:mainnet': 963000, 'LTC:mainnet': 3162000, 'DOGE:mainnet': 6338000, mainnet: 6338000,   // = LIST_EDIT_RESOLUTION_ACTIVATION per coin; the bare fallback is the highest of them
    'BTC:testnet': 154567, // set by the v0.21.0 freeze height plan
    'LTC:testnet': 4903068, // set by the v0.21.0 freeze height plan
    'DOGE:testnet': 67951140, // set by the v0.21.0 freeze height plan
    testnet: UNARMED,
    regtest: 0,
});
// train_activation
// Keyed by platform version, then network, to a BTC block height. Only MAJOR
// trains and consensus-classified hotfixes get a row; a MINOR or PATCH train adds
// none, and resolveRuleSet then keeps the fleet on the previous entry with no
// ceremony change. Regtest is 0 on every row because regtest stacks are rebuilt
// from genesis and so exercise the new rule set end to end rather than the
// migration. Mainnet is 0 on every row, so launch runs each rule set from genesis; a
// train cut after launch arms mainnet ABOVE the tip, so the fleet runs the new binary
// under the OLD rules until that height. Nothing here is edited outside a train cut.
addGate('train_activation.TRAIN_ACTIVATION', 'ruleset', {
    // The launch rule set and the floor. Zero on every network because there is no
    // earlier rule set to migrate from: the launch binary IS the first rule set, and
    // a floor above genesis would leave the pre-floor range resolving to nothing.
    '1.0.0': { mainnet: 0, testnet: 0, regtest: 0 },
    // The XCHAIN bridge rule set, armed at the v0.19.0 cut. Mainnet is ARMED at genesis
    // (0), at or below every mainnet XCHAIN_BRIDGE_ACTIVATION height, so the rule set
    // is in force wherever the bridge is armed on mainnet.
    // Testnet: SIZED 2026-09-16, re-cut 16:33Z, from chain_tip TBTC 152,716 + 71 blocks,
    // which is ceil(10 h / 508.8 s per block measured over the preceding 99 blocks), about
    // 10.0 h. The first sizing (11:53Z, 152,716 itself) was overrun by the chain while the
    // cut waited on the e2e matrix, so the boundary was re-cut from the new tip with a lead
    // long enough to cover that wait plus the roll. That is the rolling-upgrade window the
    // fleet roll must finish inside (over 6x the 90 minute roll budget), and every testnet
    // bridge height below sits above it on the same BTC clock, so a node lacking this rule
    // set halts before it can grade a bridge action.
    '0.19.0': { mainnet: 0, testnet: 152787, regtest: 0 },
    // The mirror-admission rule set, armed at the v0.20.0 cut: the producer and consumer
    // admission maps and the anchor-attest barrier replace the effective_time binding, so a
    // node without them grades an admission-stamped row under the rule it replaced. Mainnet
    // is ARMED at genesis (0), as the whole mirror-admission family is on mainnet.
    // Testnet: SIZED 2026-09-17 22:45Z, chain_tip TBTC 152,891 + 225
    // blocks, which is ceil(36 h / 576.7 s per block), about 36.0 h. The cadence is measured
    // over a trailing window as long as the lead being sized (53 h here), never the last 99
    // blocks: a 99-block window on a testnet difficulty burst is noise, and it is what pulled
    // the LTC leg of this family two days off its BTC counterpart a day after the first cut.
    // That lead is the rolling-upgrade window the fleet roll must finish inside (24x the 90
    // minute roll budget), and every testnet mirror-admission height sits above it on the same
    // BTC clock, so a node lacking this rule set halts before it can grade an admission-stamped
    // row.
    // RE-SLID 2026-09-23 for the v0.20.1 patch train, after the live tips overran the
    // 2026-09-19 slide before the freeze: margin is 40 h to the nearest armed height, converted
    // at each coin's fastest defensible cadence. Chain_tip TBTC 153,698 at 2026-09-23T15:55Z
    // + 376 blocks, ceil(40 h / 383.04 s per block, the least-squares bound). The
    // mirror-admission family below re-slides onto the same instant plus its own 17 h and 6 h
    // offsets. LTC:testnet mirror admission ships disabled on this train and is
    // untouched by this reslide; it arms on a later train.
    '0.20.0': { mainnet: 0, testnet: 154074, regtest: 0 },
    '0.21.0': { mainnet: 0, testnet: 154566, regtest: 0 },
});
// xchain_bridge_activation
// XCHAIN_BRIDGE_ACTIVATION: the height on the chain being parsed at/above which XBRIDGE is
// legal. Below it a broadcast v0 or v1 is 'invalid: XBRIDGE before activation' (the
// per-feature shape anchor.js uses; the central 'invalid: ACTION is not yet activated' only
// fires on software that predates the action) and no v2 is ever injected, so pre-activation
// block hashes are unchanged on every chain.
//
// Keyed on the chain's OWN block_index, never on a transfer's snapshot_block: the row being
// judged is the action mined here. The hub reads the same map for the chain a leg was mined
// on, and signs nothing for a chain that has not reached its own height.
//
// KEYED '<COIN>:<network>', with the bare network key as the fallback (the shape
// stake_key_reuse_activation.js already uses one map over). One testnet number cannot serve
// three chains: the bridge arms on TBTC, TLTC and TDOGE, whose tips differ by orders of
// magnitude (about 152,110 / 4,884,193 / 67,889,993 measured 2026-09-12), so a single height
// is either already passed on two of them at boot or unreachable on the third. A coin with
// no entry of its own inherits the bare network key, which leaves an unlisted chain inert
// rather than undecided.
//
// Mainnet is ARMED at each coin's XChain genesis height (BTC 950000, LTC 3120000, DOGE
// 6240000), above the 0.19.0 train boundary at 0; the bare mainnet fallback is 0.
// Testnet is SIZED AT THE v0.19.0 CUT, one dated instant PER CHAIN, from the three chain
// tips and their last-99-block cadences read in one sitting (2026-09-16 16:33Z, the re-cut
// after the 11:53Z sizing was overrun: TBTC 152,716 at 508.8 s per block, TLTC 4,887,644 at
// 141.8 s, TDOGE 67,900,748 at 27.4 s). The two destinations arm ceil(10 h / cadence) blocks
// above their tips and BTC, the ORIGIN of the v0 lock, arms ceil(30 h / cadence) above its
// tip and so LAST in wall clock, because the lock
// handler never checks the destination's own activation: a destination arming later would
// admit a lock nothing can mint, and the 3x gap is the band a destination cadence can slow by
// before that ordering breaks. All three sit above the TRAIN_ACTIVATION 0.19.0 testnet
// boundary on the BTC clock, so a node lacking the rule set halts before it grades a bridge
// action. Regtest is 0 and stays bare, because one regtest number fits every chain and the
// e2e rail exercises the armed rule from genesis.
addGate('xchain_bridge_activation.XCHAIN_BRIDGE_ACTIVATION', 'height', {
    'BTC:mainnet':  950000,
    'LTC:mainnet':  3120000,
    'DOGE:mainnet': 6240000,
    mainnet:        0,   // fallback for a coin with no entry above
    'BTC:testnet':  152929,       // SIZED 2026-09-16, re-cut 16:33Z: chain_tip 152,716 + 213 (30 h at 508.8 s/blk), about 30.1 h, the origin, last
    'LTC:testnet':  4887898,      // SIZED 2026-09-16, re-cut 16:33Z: chain_tip 4,887,644 + 254 (10 h at 141.8 s/blk), about 10.0 h
    'DOGE:testnet': 67902062,     // SIZED 2026-09-16, re-cut 16:33Z: chain_tip 67,900,748 + 1314 (10 h at 27.4 s/blk), about 10.0 h
    testnet:        UNARMED,   // fallback: a testnet coin with no entry above stays dark
    regtest:        0,            // genesis-active so the e2e rail exercises the armed rule
});
// Part 5 holds these earlier rows because parts 1 to 4 are near their line limit and have concurrent additions.
// anchor_empty_fold_reject_activation
addGate('anchor_empty_fold_reject_activation.ANCHOR_EMPTY_FOLD_REJECT_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 156230,
    'LTC:testnet': 4912984,
    'DOGE:testnet': 67989993,
    testnet: UNARMED,
    regtest: 0,
});
// cooldown_maturity_escrow_reversal_activation
// A reorg that orphans a legacy cooldown maturity deletes the refund credit; from this
// height it also deletes the paired negative escrow release, which otherwise survives and
// is written a second time when the cooldown re-matures. Keyed on the rollback's own target
// block. Gated because the delete moves the supply a reorged node hashes afterwards, so
// the fleet needs one switch height per network.
addGate('cooldown_maturity_escrow_reversal_activation.COOLDOWN_MATURITY_ESCROW_REVERSAL_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 156230,
    'LTC:testnet': 4912984,
    'DOGE:testnet': 67989993,
    testnet: UNARMED,
    regtest: 0,
});
// dispenser_refill_policy_activation
// A format-2 DISPENSER edit that adds GIVE_ESCROW moves the give token into escrow, the same
// movement a create makes. From this height the refill is refused while the token sleeps or
// while its allow and block lists exclude the refilling SOURCE, as a create and a SEND are.
// Keyed on the edit's own block. Gated because the refusal turns a refill every node
// accepted into an invalid one, so the fleet needs one switch height per network.
addGate('dispenser_refill_policy_activation.DISPENSER_REFILL_POLICY_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 156230,
    'LTC:testnet': 4912984,
    'DOGE:testnet': 67989993,
    testnet: UNARMED,
    regtest: 0,
});
// anchor_fold_activation
addGate('anchor_fold_activation.ANCHOR_FOLD_ACTIVATION', 'height', { mainnet: 0, 'BTC:testnet': 155001, 'LTC:testnet': 4906040, 'DOGE:testnet': 67962387, testnet: UNARMED, regtest: UNPINNED });
// anchor_row_root_activation: regtest arms through XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION.
addGate('anchor_row_root_activation.ANCHOR_ROW_ROOT_ACTIVATION', 'height', { 'BTC:mainnet': 981280, 'LTC:mainnet': 3234805, 'DOGE:mainnet': 6509936, mainnet: UNARMED, 'BTC:testnet': 167982, 'LTC:testnet': 5205393, 'DOGE:testnet': 68206700, testnet: UNARMED, regtest: UNPINNED });
// archive_rollcall_presence_activation: the height on the BTC snapshot_block at/above
// which the archive leg is judged against the archive_publish set, the stake-weighted
// oracle_publish set minus every source the latest rolled roll-call epoch (close_block at
// or below that block) recorded absent. Read with coin BTC on every side, the DOGE indexer
// included. Mainnet is ARMED at genesis (0) and each testnet chain at its own height; the
// bare testnet entry is UNARMED. Regtest is 0: with no rolled epoch the set equals oracle_publish.
addGate('archive_rollcall_presence_activation.ARCHIVE_ROLLCALL_PRESENCE_ACTIVATION', 'height', { mainnet: 0, 'BTC:testnet': 158557, 'LTC:testnet': 4949697, 'DOGE:testnet': 68035864, testnet: UNARMED, regtest: 0 });
// archive_section_verdict_activation
addGate('archive_section_verdict_activation.ARCHIVE_SECTION_VERDICT_STATE_HASH_ACTIVATION', 'height', { mainnet: 0, 'BTC:testnet': 155001, 'LTC:testnet': 4906040, 'DOGE:testnet': 67962387, testnet: UNARMED, regtest: UNPINNED });
// attest_relay_response_deadline_activation: relay responses landing on an origin
// chain after the request's deadline are rejected. The flag day is the landing
// block's consensus timestamp; the deadline comparison itself stays in that
// chain's block-height plane.
addGate('attest_relay_response_deadline_activation.ATTEST_RELAY_RESPONSE_DEADLINE_ACTIVATION', 'time', {
    mainnet: 0,
    'BTC:testnet': 1791804379,
    'LTC:testnet': 1791804379,
    'DOGE:testnet': 1791804379,
    testnet: 1791804379,
    regtest: 0,
});
// bridge_row_fields_terminal_activation: malformed transfer rows stop consuming
// bridge settle cap slots after the flag day.
addGate('bridge_row_fields_terminal_activation.BRIDGE_ROW_FIELDS_TERMINAL_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 156230,
    'LTC:testnet': 4912984,
    'DOGE:testnet': 67989993,
    testnet: UNARMED,
    regtest: 0,
});
// checkpoint_supersede_activation: the height on the BTC snapshot_block at/above which a
// state checkpoint may carry supersedes_from and rules_digest, the marker a hub sets on the
// first checkpoint after its indexer replays from a retroactively moved gate height. Under
// it the canonical gains '|SUPERSEDE|' + supersedes_from + '|' + rules_digest after the root
// suffix, and readers report every earlier checkpoint at or above supersedes_from as
// superseded; below it a checkpoint carrying the fields is refused. Read with coin BTC on
// every side. Mainnet is ARMED at genesis (0) and each testnet chain at its own height;
// the bare testnet entry is UNARMED. Regtest is 0 so the rail drill runs it.
addGate('checkpoint_supersede_activation.CHECKPOINT_SUPERSEDE_ACTIVATION', 'height', { mainnet: 0, 'BTC:testnet': 158557, 'LTC:testnet': 4949697, 'DOGE:testnet': 68035864, testnet: UNARMED, regtest: 0 });
// list_share_producer_activation: the hub snapshot plane begins producing shared-list versions.
addGate('list_share_producer_activation.LIST_SHARE_PRODUCER_ACTIVATION', 'height', {
    mainnet: 0,
    testnet: 154777,
    regtest: 0,
});
// list_share_consumer_activation: each chain begins applying shared-list versions and references.
addGate('list_share_consumer_activation.LIST_SHARE_CONSUMER_ACTIVATION', 'height', {
    'BTC:mainnet': 963000, 'LTC:mainnet': 3162000, 'DOGE:mainnet': 6338000, mainnet: 0,   // = TOKEN_POLICY_INHERITANCE_ACTIVATION per coin
    testnet: UNARMED,
    'BTC:testnet': 154777,
    'LTC:testnet': 4905004,
    'DOGE:testnet': 67956922,
    regtest: 0,
});
// list_meta_activation: the hub reads it with coin BTC at snapshot_block.
addGate('list_meta_activation.LIST_META_ACTIVATION', 'height', {
    mainnet: 0,
    testnet: UNARMED,
    'BTC:testnet': 155001,
    'LTC:testnet': 4906040,
    'DOGE:testnet': 67962387,
    regtest: 0,
});
// mirror_admission_margin_activation: per-chain margins that replace a table's
// legacy admission margin at the named chain height.
addGate('mirror_admission_margin_activation.ADMIT_CHAIN_MARGIN_BLOCKS', 'constant', {
    DOGE: {
        bridge_transfers:       14,
        cross_chain_calls:      14,
        cross_chain_matches:    14,
        list_snapshots:         14,
        policy_snapshots:       14,
        price_snapshots:        16,
        remote_token_snapshots: 14,
    },
    // LTC testnet bursts leave the hub watermark 5 to 12 blocks behind the tip on the
    // 8-minute round tables, so 12 plus 2 blocks of headroom. price_snapshots waits a
    // 10-minute window: at the burst cadence that trails 12 blocks in 8 minutes it trails
    // 15, plus the same 2, so 17. Both stay inside ADMIT_MAX_FUTURE_BLOCKS.LTC (24).
    LTC: {
        bridge_transfers:       14,
        cross_chain_calls:      14,
        cross_chain_matches:    14,
        list_snapshots:         14,
        policy_snapshots:       14,
        price_snapshots:        17,
        remote_token_snapshots: 14,
    },
});
addGate('mirror_admission_margin_activation.ADMIT_CHAIN_MARGIN_ACTIVATION', 'height', {
    mainnet:        0,
    'DOGE:mainnet': 0,
    'DOGE:testnet': 67989993,
    'LTC:mainnet':  0,
    'LTC:testnet':  4949697,
    regtest:        0,
});
// oracle_price_age_hourly_activation: gates the hourly price-snapshot age limit
// for fee pricing, fee views, attest settlement and VM oracle data.
addGate('oracle_price_age_hourly_activation.ORACLE_PRICE_AGE_HOURLY_ACTIVATION', 'height', {
    mainnet: 0,
    testnet: UNARMED,
    'BTC:testnet': 154778,
    'LTC:testnet': 4905005,
    'DOGE:testnet': 67956923,
    regtest: 0,
});
// oracle_hourly_window_activation: gates the first oracle round from which hubs
// group rounds into hourly windows.
addGate('oracle_hourly_window_activation.ORACLE_HOURLY_WINDOW_FIRST_ROUND', 'constant', {
    mainnet: 0,
    testnet: 5082,
    regtest: 0,
});
// oracle_round_time_activation: gates that the signed PRICE v0 timestamp is
// the nominal round start and that followers refuse any other timestamp.
addGate('oracle_round_time_activation.ORACLE_ROUND_TIME_ACTIVATION', 'height', {
    mainnet: 0,
    testnet: UNARMED,
    'BTC:testnet': 155158,
    'LTC:testnet': 4907593,
    'DOGE:testnet': 67966647,
    regtest: 0,
});
// order_match_price_cross_activation: the ORDER book price-cross test. With
// GIVE_PRICE = GET_AMOUNT / GIVE_AMOUNT and GET_PRICE = GIVE_AMOUNT / GET_AMOUNT both
// sides quote the same unit, so a resting order is fillable when the incoming order's
// GIVE_PRICE (its ask) does not exceed the resting order's GET_PRICE (its bid). Below
// this height the legacy test, which compares the two the other way, stands, so pairs
// whose limits do not cross fill and pairs whose limits cross do not. The indexer reads
// it with its own coin at the ORDER_MATCH block; the hub's cross-chain book reads the
// bare network entry at the match's BTC snapshot_block, so a release that adds
// <COIN>:<network> heights for the indexers also sizes the bare entry for the hub.
// Armed from genesis (0) on mainnet; armed on testnet per chain, with the bare entry at the BTC height for
// the hub; armed from genesis on regtest.
addGate('order_match_price_cross_activation.ORDER_MATCH_PRICE_CROSS_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 156908,
    'LTC:testnet': 4927400,
    'DOGE:testnet': 68005165,
    testnet: 156908,
    regtest: 0,
});
// remote_token_admission_activation: admission by height for the remote-token pin. The
// hub reads the bare network entry at a remote_token_snapshots row's BTC snapshot_block:
// from it the row carries an admit_block_<c> for every chain and the map is signed into
// the XREMOTE canonical. An indexer reads it with its own coin at the ORDER or SWAP
// create's block B: from it the create is judged against the newest finalized pin whose
// admit_block_<c> is at or below B, behind a height barrier on the hub's
// remote_token_snapshots watermark, so the verdict no longer depends on when the pin
// reached this node's mirror. A pin with no height for the reading chain is never read
// at or above it. A release that adds <COIN>:<network> heights for the indexers sizes the
// bare entry for the hub below every one of them. Armed from genesis (0) on mainnet; armed on testnet per
// chain, with the bare entry at the BTC height for the hub. The regtest entry is UNPINNED: a venue arms it, hub and indexers together, with
// XC_REMOTE_TOKEN_ADMISSION_REGTEST_ACTIVATION (shared_rows.js), because a pin-reading block
// waits about one xdex round window for the height watermark.
addGate('remote_token_admission_activation.REMOTE_TOKEN_ADMISSION_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 156908,
    'LTC:testnet': 4927400,
    'DOGE:testnet': 68005165,
    testnet: 156908,
    regtest: UNPINNED,   // ARMS by XC_REMOTE_TOKEN_ADMISSION_REGTEST_ACTIVATION at read
});
// stateHash: the state_hash class for the batch-completion stamp on a surviving v5 attest head.
// Armed on each mainnet chain above its genesis dump block, on testnet per chain at the row's heights, and from genesis on regtest.
addGate('stateHash.ATTEST_BATCH_HEAD_STATE_HASH_ACTIVATION', 'height', {
    'BTC:mainnet': 980201, 'LTC:mainnet': 3154250, 'DOGE:mainnet': 6498501,   // above each genesis block, whose bundled dump hashes carry no attest_batch_head section
    'BTC:testnet': 156230,
    'LTC:testnet': 4912984,
    'DOGE:testnet': 67989993,
    testnet: UNARMED,
    regtest: 0,
});
// attest_chain_response_activation: ATTEST v7 responses bind from BTC for
// requests admitted at or above this request-block height. Every reader uses
// coin BTC because the request row is materialized on BTC even for relays.
addGate('attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_ACTIVATION', 'height', { mainnet: UNARMED, 'BTC:mainnet': 982200, 'LTC:mainnet': 3238700, 'DOGE:mainnet': 6519700, testnet: UNARMED, 'BTC:testnet': 166300, 'LTC:testnet': 5175540, 'DOGE:testnet': 68215100, regtest: 0 });
addGate('wallet_cpfp_descriptor_parity.CPFP_DESCRIPTOR_PARITY_ACTIVATION', 'height', { mainnet: UNARMED, 'BTC:mainnet': 982200, 'LTC:mainnet': 3238700, 'DOGE:mainnet': 6519700, testnet: UNARMED, 'BTC:testnet': 168720, 'LTC:testnet': 5175540, 'DOGE:testnet': 68215100, regtest: 0 });
addGate('wallet_chunk_reveal_policy.CHUNK_REVEAL_POLICY_ACTIVATION', 'height', { mainnet: UNARMED, 'BTC:mainnet': 982200, 'LTC:mainnet': 3238700, 'DOGE:mainnet': 6519700, testnet: UNARMED, 'BTC:testnet': 168720, 'LTC:testnet': 5175540, 'DOGE:testnet': 68215100, regtest: 0 });
addGate('wallet_atomic_fee_rate_policy.ATOMIC_FEE_RATE_POLICY_ACTIVATION', 'height', { mainnet: UNARMED, 'BTC:mainnet': 982200, 'LTC:mainnet': 3238700, 'DOGE:mainnet': 6519700, testnet: UNARMED, 'BTC:testnet': 168720, 'LTC:testnet': 5175540, 'DOGE:testnet': 68215100, regtest: 0 });
// SHARED-GATES END
