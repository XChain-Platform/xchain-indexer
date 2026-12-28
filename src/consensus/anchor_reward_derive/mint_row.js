/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 **********************************************************************
 *
 * The last two gates deriveAnchorRewards puts between a mirrored row and a
 * minted reward, after the flag-days and the XANCPUB re-verification: the
 * mined DOGE anchor, re-proved and bound to this exact reward tuple, and the
 * validator_rewards write itself. Every activation read stays in
 * anchor_reward_derive.js, which hands this step the amount the family pays.
 *
 ********************************************************************/

'use strict';

const arKey = require('../../actions/anchor/anchor_reward_key.js');
const { getLogger } = require('../../observability/index.js');
const { isLegacyRewardPinned } = require('./legacy_reward_pins.js');
const gateRegistry = require('../gate_registry.js');

const REPLAY_STATUS_NODE_CLASS =
    'anchor_replay_status_node_class_activation.ANCHOR_REPLAY_STATUS_NODE_CLASS_ACTIVATION';
const SUPERSESSION_MARKER =
    'anchor_supersession_marker_activation.ANCHOR_SUPERSESSION_MARKER_ACTIVATION';

// Thrown when a matured reward cannot be PROVEN either way at this block (no DOGE
// visibility, DOGE unreachable, or the anchor is not yet buried deep enough). The block
// loop catches it, does not advance, and retries the block: deferring is the only outcome
// that keeps every node deriving the identical set at the identical height. Deriving
// without the proof would pay for an anchor that may never have landed; SKIPPING would make
// the reward set depend on one node's network luck and fork the ledger just as badly.
class AnchorProofUnavailableError extends Error {
    constructor(message){ super(message); this.name = 'AnchorProofUnavailableError'; }
}

// Whether the LEGACY_ANCHOR_REWARD_PIN gate is on for this block. It is evaluated at
// blockIndex through `m.protocolChanges.isEnabled`; an explicit boolean
// `m.legacyAnchorRewardPin` overrides it for focused tests. Production derivation supplies
// protocolChanges from XChainIndexer's block pass; with neither supplied the gate reads as off.
async function legacyPinGateOn(m){
    if(typeof m.legacyAnchorRewardPin === 'boolean'){ return m.legacyAnchorRewardPin; }
    if(m.protocolChanges && typeof m.protocolChanges.isEnabled === 'function'){
        return (await m.protocolChanges.isEnabled('LEGACY_ANCHOR_REWARD_PIN', Number(m.blockIndex))) === true;
    }
    return false;
}

// Prove one gated, re-verified row's DOGE anchor mined, then mint its reward. `m` carries
// the BTC block being processed (blockIndex), the AnchorProofClient (proof, which may be
// absent), the burial depth (minConfirmations) and the amount the reward family pays
// (amount). Above the LEGACY_ANCHOR_REWARD_PIN gate the pre-restart wire bytes 6 and 7
// stop proving a reward: the gate's verdict is handed to proveMined as legacyDropped.
// Returns what createValidatorReward returned, or false when the proof is rejected;
// throws AnchorProofUnavailableError when it cannot be decided.
async function mintProvenRow(indexerDb, row, m){
    let verdict = await proveRow(row, m);
    if(verdict === 'pinned') return false;
    if(verdict === 'unknown')
        throw new AnchorProofUnavailableError(
            'anchor reward ' + row.reward_type + '/' + row.round_reference + ' (publisher ' +
            String(row.publisher).toLowerCase() + ') matured at BTC block ' + m.blockIndex +
            ' but its DOGE anchor ' + (row.doge_anchor_txid || '<none>') + ' could not be proven mined; ' +
            'deferring the block (wire DOGE_INDEXER_URL on this indexer if this persists)');
    if(verdict !== 'verified'){
        getLogger().warn('anchor reward ' + row.reward_type + '/' + row.round_reference + ' publisher ' +
                     String(row.publisher).toLowerCase() + ': DOGE anchor proof REJECTED (' +
                     (row.doge_anchor_txid || '<no txid>') + '); no reward derived');
        return false;
    }
    return mintRow(indexerDb, row, m);
}

// The proof half of mintProvenRow, deciding nothing: 'pinned' for a LEGACY_ANCHOR_REWARD_PIN
// tuple, otherwise the AnchorProofClient's verdict on this row's own doge_anchor_txid
// ('verified', 'rejected', or 'unknown' when it cannot be decided here).
async function proveRow(row, m){
    // LEGACY_ANCHOR_REWARD_PIN: a tuple pinned from the pre-restart chain is not minted again.
    const legacyDropped = await legacyPinGateOn(m);
    if(legacyDropped && isLegacyRewardPinned({
        reward_type: row.reward_type, round_reference: row.round_reference,
        snapshot_block: row.snapshot_block, publisher: String(row.publisher).toLowerCase(),
        txid: row.doge_anchor_txid
    }, m.legacyRewardPins)){
        getLogger().warn('anchor reward ' + row.reward_type + '/' + row.round_reference + ' publisher ' +
                     String(row.publisher).toLowerCase() + ' is a LEGACY_ANCHOR_REWARD_PIN tuple; no reward derived');
        return 'pinned';
    }
    // The mirror says this reward's anchor was mined. Prove it against DOGE
    // ourselves before minting: the mirror is transport, and the hub that wrote the
    // row is exactly the party the reward pays. 'rejected' is chain-determined and
    // fleet-uniform, so it skips this row permanently; 'unknown' is a local
    // visibility failure, so it defers the whole block rather than letting this
    // node's reward set diverge from its peers'.
    return await (m.proof ? m.proof.proveMined({
        txid:            row.doge_anchor_txid,
        rewardType:      String(row.reward_type),
        roundReference:  Number(row.round_reference),
        snapshotBlock:   Number(row.snapshot_block),
        publisher:       String(row.publisher).toLowerCase(),
        network:         String(row.network),
        minConfirmations: m.minConfirmations,
        legacyDropped:   legacyDropped,
        replayNodeClass: gateRegistry.activeAt(REPLAY_STATUS_NODE_CLASS, String(row.network), 'BTC',
                                               Number(m.blockIndex), null) === true,
        // Judged at the bundle header's BTC snapshot block, the height the DOGE parser reads.
        markerSections:  gateRegistry.activeAt(SUPERSESSION_MARKER, String(row.network), 'BTC',
                                               Number(row.snapshot_block), null) === true
    }) : 'unknown');
}

// The write half of mintProvenRow, for a row whose anchor proved: what createValidatorReward
// returned. Nothing it writes comes from doge_anchor_txid or publisher_attestations, so any
// proven copy of one tuple mints the same reward row.
async function mintRow(indexerDb, row, m){
    // block_index = snapshot_block (the earn-block, where the stake source resolves);
    // derive_block_index = the current BTC block, which is where the row is actually
    // minted. Without the second stamp a reorg to any height in (snapshot_block,
    // blockIndex] orphans the minting block yet leaves the reward in place, because the
    // rollback delete only scopes on block_index.
    return indexerDb.createValidatorReward(
        String(row.publisher).toLowerCase(), Number(row.round_reference), String(row.reward_type),
        m.amount, Number(row.snapshot_block), true, Number(m.blockIndex),
        arKey.rewardRoundQualifier(row.reward_type, row.snapshot_block));
}

module.exports = { AnchorProofUnavailableError, mintProvenRow, proveRow, mintRow };
