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
 * XChain Indexer - Hub mirror schema version
 *
 * Schema version of the hub-db mirror contract (WS broadcasts + REST
 * snapshots). The hub stamps every payload with this number; the indexer
 * refuses to apply rows from a hub running a different version, so a hub that
 * adds a consensus-relevant column before this indexer migrates cannot
 * silently fork the ledger. MUST stay in lockstep with
 * xchain-hub/src/hub_schema_version.js; bump both together whenever the mirror
 * row shape changes OR the mirror set gains a table (a table this indexer does
 * not know about fails by omission rather than by column, which forks the ledger
 * just as quietly).
 *
 ********************************************************************/

// v2: capability_snapshots.uq_cap_snap gained `source`, so the hub now
// mirrors both (source, pubkey) rows for a multi-source key. Lockstep with
// xchain-hub/src/hub_schema_version.js (already at v2); a v1 indexer must reject
// the v2 stream until its own uq_cap_snap is widened (2026-07-20 migration).
//
// v3: the mirror set gained anchor_reward_attestations (HUB_STATE_TABLES
// in hub_db_sync/mirror_tables.js). It carries the hub's XANCPUB publisher-attestation quorum,
// from which this indexer derives the COLLECT-spendable anchor/archive reward, so
// an indexer predating the table under-derives a money rail rather than merely
// missing history. That table shipped under an unbumped v2, so a pre
// indexer accepted a current hub instead of failing closed; v3 restores the gate.
// A v2 indexer must reject the v3 stream until it has applied the 2026-07-21
// anchor-reward-attestations migration.
//
// v4: anchor_reward_attestations gained doge_anchor_txid, the MINED DOGE anchor
// each attested reward is proof-bound to. This indexer re-proves that txid against
// the DOGE indexer (getanchorconfirmations) before minting the reward, so a mirror
// stream without the column leaves it deriving a COLLECT-spendable reward it cannot
// bind to any landed anchor. A v3 indexer must reject the v4 stream until it has
// applied the 2026-08-13-anchor-reward-attestations-doge-anchor-txid migration.
//
// v5: the mirror set gained attestation_responses (HUB_STATE_TABLES in
// hub_db_sync/mirror_tables.js). It carries a finalized ATTEST response, signed by the
// responsible set over the mirror-era canonical, so the response no longer
// needs a validator-paid on-chain ATTEST v1 transaction and its Bitcoin fee
// (the ATTEST response-mirror design). A v4 indexer does not
// merely miss rows here: without the table it never learns that a response
// finalized at all, so the request it is waiting on times out instead of
// resolving. A v4 indexer must reject the v5 stream until it has applied the
// 2026-09-03-attestation-responses migration.
//
// v6: the mirror set gained bridge_transfers and policy_snapshots (CROSS_CHAIN_TABLES in
// hub_db_sync/mirror_tables.js). bridge_transfers carries the cross_chain quorum's signed transfer
// record, from which this indexer injects the XBRIDGE settle leg that credits a
// destination address and moves that chain's supply; policy_snapshots carries the signed
// origin-token policy the destination materializes onto a bridged copy. A v5 indexer does
// not merely miss rows here: without bridge_transfers the bridge barrier never opens, so a
// transfer whose source leg has ALREADY debited on the other chain is never applied, and
// the escrow behind it is held against nothing. A v5 indexer must reject the v6 stream
// until it has applied the 2026-09-12-bridge-tables migration.
//
// ROLL ORDER MATCHES THE CROSS-CHAIN PRECEDENT'S "hub first" (measured on the
// regtest rail 2026-09-12). The version check is strict equality in both
// directions, so a stale reader is not the only failure mode: a v6 explorer
// against a standing v5 hub refused every
// mirror row with "HubDbSync: hub schema_version 5 != local 6 for
// price_snapshots; refusing to apply row". There is no order that avoids the
// halt window, only which side waits, so the hub rolls FIRST and this indexer
// follows it back to back with the explorer (regtest measured about 2.5 minutes
// per indexer image for that window).
//
// v7: seven mirror tables gained the admission-height columns the time-keyed
// barrier family binds on: attestation_responses.admit_block_btc, the
// admit_block_btc/ltc/doge triple on cross_chain_matches, cross_chain_calls,
// bridge_transfers, policy_snapshots and price_snapshots, and the unsigned
// oracle_prices.admit_block. Above the consumer activation this indexer admits
// a mirrored row by height (heights[table][chain] >= B - margin) instead of by
// clock and rebuilds the signed admission map from those columns before it
// applies the row, so a v6 hub streaming rows without them does not merely
// miss a field: an activated indexer could verify no era row at all. A v6
// indexer must reject the v7 stream until it has applied the
// 2026-09-16-admission-height migration.
//
// v7 ROLL (2026-09-16): the strict-equality halt window is unavoidable again,
// so the v6 order stands: the hub rolls FIRST and stamps 7, then this indexer
// and the explorer follow back to back. One bound is new: the whole v7 roll
// completes BELOW every network's mirror-admission activation height (C17).
// The heights watermark rides frames that carry no schema_version, so a v7
// indexer above the activation against a v6 hub would see no heights and defer
// forever under the fail-closed rule, while below the activation the same
// mismatched pair only parks the mirror for the roll window.
//
// v8: the mirror set gains list_snapshots, the quorum-signed append-only shared-list
// version stream. Strict equality applies in both directions: the hub rolls first,
// then every indexer and the explorer follow back to back. The roll completes below
// every LIST_SHARE_CONSUMER_ACTIVATION height, before any consumer can require the
// new mirror table. A v7 indexer must reject the v8 stream until it has applied the
// 2026-09-30-list-share-tables migration.
//
// v9: list_snapshots gained name, description and meta_hash so every shared-list
// version can carry metadata bound to the signed record. A stale reader cannot
// interpret the expanded row and must reject the stream until it has applied the
// 2026-10-02-list-snapshots-meta migration.
//
// v9 ROLL: the v8 order stands. The hub rolls FIRST and stamps 9, then every
// indexer and the explorer roll back to back behind it. The whole roll completes
// BELOW every network's LIST_META_ACTIVATION height.
//
// v10: the mirror set gained remote_token_snapshots, the validator-signed
// remote-token records (tick, decimals and owner per source action). Like v3,
// the table entered the mirror set under v9 without a bump of its own, so a v9
// reader missing it was not refused; v10 restores the gate. A stale reader must
// reject this stream until it has the table: an indexer gets it from the
// 2026-10-09-remote-token-snapshots migration (mode=auto, applied at startup,
// not a deploy precondition), and a vendored mirror client creates it from its
// hub-mirror copy of the same table. Strict equality still
// applies in both directions, so a v9 reader must reject the v10 stream and a v10
// reader must reject a v9 hub. The hub rolls FIRST and stamps 10, then every
// indexer and the explorer follow back to back, as for v8 and v9.
//
// v11: remote_token_snapshots gained admit_block_btc, admit_block_ltc and admit_block_doge,
// the signed admission map a pin carries from remote_token_admission_activation. A v10
// reader drops the columns on apply, so on an armed venue it could not bind a pin to the
// block it was admitted at, and a v10 hub serves no admission map at all; strict equality
// refuses both pairings by name instead. An indexer gets the columns from the
// 2026-10-14-remote-token-admission migration (mode=auto, applied at startup), and the
// explorer from its later-column mirror migration.
//
// v11 ROLL: the v10 order stands. The hub rolls FIRST and stamps 11, then every indexer and
// the explorer roll back to back behind it. The whole roll completes BELOW every network's
// remote_token_admission_activation height.
//
// v12: the mirror set gained anchor_root_batches and anchor_root_rows. They carry
// only anchored form-2 archive bodies and proof leaves; earlier readers omit the
// recovery material entirely, so strict equality parks them until both tables exist.
const HUB_SCHEMA_VERSION = 12;

module.exports = { HUB_SCHEMA_VERSION };
