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
 **********************************************************************
 *
 * XChain Platform - bridge escrow proof transport: choosing the checkpoint.
 *
 * The first of the two obligations this module discharges for bridge_checkpoint_check.js:
 * select the checkpoint DETERMINISTICALLY, and hand over only one whose own quorum this node
 * has established. The canonical rebuild and the re-verification that establishes a mirrored
 * row sit here with the selection they serve.
 *
 ********************************************************************/

'use strict';

const ed25519 = require('../ed25519.js');
const swq     = require('../stake_weighted_quorum.js');
const eq      = require('../equivocation_header.js');
const { anchorMatched } = require('../bridge_checkpoint_check/anchor_match.js');
const gateRegistry = require('../gate_registry');
const { supersedeSuffix, supersededBySeq } = require('../retroactive/checkpoint_supersede.js');
const { assertNotSuperseded } = require('../retroactive/checkpoint_trust_root.js');
const { BridgeProofUnavailableError, PROOF_STALL_REASON } = require('./stall.js');
const { getLogger } = require('../../observability/index.js');
const { logField } = require('../../util/log_field.js');

// The ANCHOR wire version that carries a checkpoint SECTION in its own right. Version 1 is the
// archive head, which carries its WRAPPER checkpoint's identity rather than being one, and
// version 2 is a continuation chunk with no identity at all. Kept as a local constant rather
// than imported from anchor_action_query.js's CHECKPOINT_VERSIONS, which deliberately admits
// the archive head for the getanchoraction read: an archive head's state_root columns are NULL
// (see sql/anchor_actions.sql), so admitting it here would select a rootless "checkpoint" that
// fails CHECKPOINT_ROOTLESS and turn a provable transfer into a refusal.
const ANCHOR_SECTION_VERSION = 0;

// The post-fold ANCHOR v3 checkpoint section. Once the fold is armed a chain publishes its
// checkpoint sections as v3, so a pick that reads only v0 finds nothing and every bridge
// transfer stalls on a node without a mirrored copy. Admitting v3 moves a consensus-visible
// pick, so it rides its own flag day, read at the processing block like the anchor-match axis.
// The lists are local to this pick and frozen: ANCHOR_SECTION_VERSION stays 0 for its
// importers, and the getanchoraction read keeps its own CHECKPOINT_SECTION_VERSIONS.
const V3_SECTION_KEY = 'bridge_checkpoint_v3_section_activation.BRIDGE_CHECKPOINT_V3_SECTION_ACTIVATION';
const CHECKPOINT_SUPERSEDE_KEY = 'checkpoint_supersede_activation.CHECKPOINT_SUPERSEDE_ACTIVATION';
const SUPERSEDER_QUORUM_KEY = 'checkpoint_superseder_quorum_activation.CHECKPOINT_SUPERSEDER_QUORUM_ACTIVATION';
const ANCHORED_MARKER_KEY =
    'anchor_supersession_marker_activation.ANCHOR_SUPERSESSION_MARKER_ACTIVATION';
const SECTION_VERSIONS_BELOW = Object.freeze([ANCHOR_SECTION_VERSION]);
const SECTION_VERSIONS_FROM_V3 = Object.freeze([ANCHOR_SECTION_VERSION, 3]);
const SECTION_VERSIONS_FROM_MARKER = Object.freeze([ANCHOR_SECTION_VERSION, 3, 4]);

function sectionVersions(ctx, btcHeight){
    if(gateRegistry.activeAt(ANCHORED_MARKER_KEY, ctx.network, 'BTC', btcHeight, null))
        return SECTION_VERSIONS_FROM_MARKER;
    return gateRegistry.activeAt(V3_SECTION_KEY, ctx.network, ctx.coin, ctx.blockIndex, null)
        ? SECTION_VERSIONS_FROM_V3
        : SECTION_VERSIONS_BELOW;
}

// A finite non-negative integer, or null. Heights arrive from a MariaDB driver that may hand
// back a number, a string or a BigInt depending on its bigint options.
function height(v){
    if(v === null || v === undefined) return null;
    if(typeof v === 'bigint') return (v >= 0n && v <= BigInt(Number.MAX_SAFE_INTEGER)) ? Number(v) : null;
    const n = Number(v);
    return (Number.isFinite(n) && Number.isInteger(n) && n >= 0) ? n : null;
}

/**
 * Rebuild the XCHECKPOINT v0 canonical for a mirrored state_checkpoints row. One of seven
 * checkpoint-family copies: the hub's canonical_forms.js canonicalCheckpoint, the SDK's and
 * sync's checkpoint.js canonicalCheckpoint, the explorer's canonicalCheckpointString and
 * bin/recovery.js checkpointCanonical (pinned to this copy by its own parity test) gate
 * the root suffix on CHECKPOINT_COMMITMENT at snapshot_block; this file and actions/anchor
 * `canonical` (FORMAT 0) append it UNCONDITIONALLY. The archive family (actions/anchor FORMAT 1,
 * bin/recovery.js wrapperCanonical, the hub's archiveCanonical) is rootless and separate.
 *
 * The unconditional append is the safety property, not a parity accident: the row's roots are
 * what selectCheckpoint hands the escrow check. Below the flag day the hub signs the rootless
 * form, so a gated rebuild would pass those signatures and adopt roots no quorum signed; this
 * form fails them instead, and the pick moves to a later root-committing checkpoint. At and
 * above the flag day every root-bearing row rebuilds the gated bytes exactly. The gated
 * supersede suffix follows those roots and remains inside the equivocation envelope.
 *
 * @param {Object} cp - a state_checkpoints row
 * @returns {string}
 */
function checkpointCanonical(cp){
    let base = ['XCHECKPOINT', cp.chain, cp.network, String(cp.block_index), cp.block_hash,
                cp.ledger_hash, cp.actions_hash, cp.contract_hash,
                String(cp.checkpoint_seq), String(cp.snapshot_block)].join('|');
    base += '|' + [String(cp.state_root || '').toLowerCase(), String(cp.state_root_version),
                   String(cp.block_merkle_root || '').toLowerCase(), String(cp.block_merkle_version)].join('|');
    const supersedeActive = gateRegistry.activeAt(CHECKPOINT_SUPERSEDE_KEY,
        cp.network, 'BTC', cp.snapshot_block, null);
    const hasSupersedeFields = cp.supersedes_from != null || cp.rules_digest != null;
    if(!supersedeActive && hasSupersedeFields)
        throw new Error('checkpoint supersede fields are not active below the gate');
    if(supersedeActive) base += supersedeSuffix(cp);
    const roundId = cp.chain + '|' + cp.network + '|' + cp.block_index + '|' + cp.checkpoint_seq;
    if(eq.isEquivHeaderActive(cp.snapshot_block, cp.network))
        return eq.buildEquivCanonical(eq.ENGINE_TAGS.CHECKPOINT, roundId, 0, base);
    return base;
}

// Refuse only the supersede-field shapes that checkpointCanonical cannot build.
// Other canonical faults remain visible rather than being hidden as an unverified row.
function supersedeFieldsRefused(cp){
    const hasFields = cp.supersedes_from != null || cp.rules_digest != null;
    if(!hasFields) return false;
    const active = gateRegistry.activeAt(CHECKPOINT_SUPERSEDE_KEY,
        cp.network, 'BTC', cp.snapshot_block, null);
    if(!active) return true;
    try {
        supersedeSuffix(cp);
        return false;
    } catch(_){
        return true;
    }
}

/**
 * Classify a mirrored checkpoint's quorum against the capability snapshot at ITS OWN
 * snapshot_block. The CROSS_SETTLE rule verbatim, on the `oracle_publish` capability (the set
 * that signs checkpoints, not the `cross_chain` set that signs transfers): a signature counts
 * only if its pubkey is in the set AND verifies, a pubkey enters the seen-set only AFTER its
 * signature verifies, stake-weighted source-deduped two-thirds at or above
 * STAKE_WEIGHTED_QUORUM_ACTIVATION and 2f+1 below it.
 *
 * An ABSENT capability snapshot is distinct from a checked failure, so marker callers can
 * defer rather than drop a marker whose validity this node cannot establish. A refused
 * supersede-field shape and every other signature failure are checked failures.
 *
 * @param {Object} cp - a state_checkpoints row
 * @param {Object} indexerDb
 * @returns {Promise<'verified'|'failed'|'unverifiable'>}
 */
async function checkpointQuorumStatus(cp, indexerDb){
    const snapshotBlock = height(cp.snapshot_block);
    if(snapshotBlock === null) return 'failed';
    if(supersedeFieldsRefused(cp)) return 'failed';
    const weighted = swq.isStakeWeightedQuorumActive(snapshotBlock, cp.network);
    const validators = weighted
        ? await indexerDb.getStakeWeightsByCapability('oracle_publish', snapshotBlock)
        : await indexerDb.getValidatorsByCapability('oracle_publish', snapshotBlock);
    const N = (validators && validators.length) ? validators.length : 0;
    if(N === 0) return 'unverifiable';

    let sigs;
    try { sigs = JSON.parse(cp.validator_signatures || '[]'); }
    catch(_){ sigs = []; }
    if(!Array.isArray(sigs)) return 'failed';

    const canonical   = checkpointCanonical(cp);
    const snapPubkeys = new Set(validators.map(v => String(v.pubkey).toLowerCase()));
    const validSigners = [], seen = new Set();
    for(const s of sigs){
        const pk  = String((s && s.pubkey) || '').toLowerCase();
        const sig = String((s && s.sig) || '').toLowerCase();
        if(seen.has(pk)) continue;
        if(!/^[0-9a-f]{64}$/.test(pk) || !/^[0-9a-f]{128}$/.test(sig)) continue;
        if(!snapPubkeys.has(pk)) continue;
        if(!ed25519.verify(canonical, sig, pk)) continue;
        seen.add(pk);
        validSigners.push(pk);
    }
    const met = weighted
        ? swq.meetsStakeThreshold(validators, validSigners)
        : (validSigners.length >= ((N <= 1) ? 1 : Math.max(2 * Math.floor((N - 1) / 3) + 1, Math.ceil((N + 1) / 2))));
    return met ? 'verified' : 'failed';
}

// Keep the exported candidate verifier's boolean contract for its existing callers.
async function verifyCheckpointQuorum(cp, indexerDb){
    return await checkpointQuorumStatus(cp, indexerDb) === 'verified';
}

// Admit only quorum-established markers to the refusal rule. A missing roster defers
// instead of dropping a marker whose validity this node cannot determine.
async function verifiedSuperseders(cp, rows, indexerDb, transferId){
    const markers = [], seen = new Set();
    for(const marker of rows){
        if(marker.supersedes_from == null) continue;
        const key = String(marker.checkpoint_seq) + ':' + String(marker.block_index);
        if(seen.has(key)) continue;
        seen.add(key);
        const status = await checkpointQuorumStatus(marker, indexerDb);
        if(status === 'verified') markers.push(marker);
        else if(status === 'unverifiable')
            throw new BridgeProofUnavailableError(transferId, PROOF_STALL_REASON.MARKER_ROSTER);
        else
            getLogger().warn('Ignored checkpoint supersession marker without quorum: chain=' +
                logField(marker.chain) + ' network=' + logField(marker.network) +
                ' checkpoint_seq=' + logField(marker.checkpoint_seq));
    }
    return markers;
}

async function assertCheckpointNotSuperseded(cp, heldRows, indexerDb, transferId, verifyMarkers){
    const superseders = await indexerDb.getMirroredCheckpointSuperseders(
        cp.chain, cp.network, cp.checkpoint_seq, cp.block_index);
    const rows = heldRows.concat(superseders || []);
    const trusted = verifyMarkers
        ? await verifiedSuperseders(cp, rows, indexerDb, transferId)
        : rows;
    assertNotSuperseded(cp, trusted);
}

function checkpointCandidate(row, source){
    return {
        chain: row.chain, network: row.network, block_index: height(row.block_index),
        checkpoint_seq: height(row.checkpoint_seq), snapshot_block: height(row.snapshot_block),
        state_root: row.state_root, state_root_version: row.state_root_version,
        supersedes_from: row.supersedes_from, rules_digest: row.rules_digest, source,
    };
}

async function firstVerifiedMirror(rows, db, transferId, anchoredMarkersActive, verifyMarkers){
    for(const row of rows){
        if(anchoredMarkersActive){
            if(!await verifyCheckpointQuorum(row, db)) continue;
        } else if(verifyMarkers){
            if(!await verifyCheckpointQuorum(row, db)) continue;
            await assertCheckpointNotSuperseded(row, rows, db, transferId, true);
        } else {
            await assertCheckpointNotSuperseded(row, rows, db, transferId, false);
            if(!await verifyCheckpointQuorum(row, db)) continue;
        }
        return checkpointCandidate(row, 'state_checkpoints');
    }
    return null;
}

/**
 * Select the checkpoint this transfer is proven against, deterministically.
 *
 * THE RULE, and it is the one bridge_checkpoint_check.js's header names: the FIRST checkpoint
 * at or after row.snapshot_block for (row.src_chain, row.network), and at that height the
 * HIGHEST checkpoint_seq. "First at or after" and not "latest": a later checkpoint would also
 * commit the escrow credit, but "latest" is a moving target that differs on every node at every
 * instant, and the whole point of the rule is that two nodes holding the same rows pick the
 * same one. The highest seq at that height is the append-only table's own latest-wins rule
 * (state_checkpoints readers take MAX(checkpoint_seq)), the tie-break when two rows name one
 * height. A reorg does not replace a signed row: the hub's round refuses a second payload at a
 * seq it already signed (xchain-hub src/anchor/checkpoint_engine/round.js claimSeqSignature).
 * After a rollback the federation signs NEW rows over the chain it now follows: on LTC and DOGE
 * those can land at heights below the old rows (not necessarily the old height itself), while
 * on BTC the cadence latch puts them above. Either way the old row's root stays on no honest
 * node, and when the new rows are not below the transfer's snapshot_block this rule still takes
 * the old row, because it takes the FIRST at or after snapshot_block. The origin's
 * getbridgeescrowproof read is what bounds that case (db/credits/escrow_divergence.js
 * divergenceSettled, or checkpointStreamStopped once the hub stops signing).
 *
 * THE AXIS. For a DOGE or LTC origin from BRIDGE_ESCROW_ANCHOR_MATCH_ACTIVATION, read at the
 * settling chain's own block, the same rule runs on the BTC anchor axis: the first checkpoint
 * whose snapshot_block is STRICTLY above row.snapshot_block, highest checkpoint_seq at that
 * snapshot_block. row.snapshot_block is a BTC height, so comparing it to a DOGE or LTC
 * block_index selected the oldest checkpoint held, from before the lock. Why strictly above
 * commits the lock is in bridge_checkpoint_check/anchor_match.js. A BTC origin, and every
 * origin below the activation, keeps the block_index rule exactly.
 *
 * Both sources are queried and the candidates are MERGED before the pick, rather than one
 * being preferred: a node that holds the anchor for height 105 and a mirrored row for 102 must
 * select 102, the same as a node that holds only the mirror, or "which source do I have" would
 * silently become an input to a consensus-visible verdict.
 *
 * @param {Object} row - the bridge_transfers row about to be applied
 * @param {Object} ctx - the settle-pass context { indexerDb, ... }
 * @returns {Promise<Object|null>} the checkpoint envelope member
 *          { chain, network, block_index, checkpoint_seq, snapshot_block, state_root,
 *            state_root_version, source }, or null when none is held locally (STALL)
 * @throws {Error} a source read fault or a superseded mirrored trust root
 */
async function selectCheckpoint(row, ctx){
    const chain     = String(row.src_chain || '');
    const network   = String(row.network || '');
    const atOrAfter = height(row.snapshot_block);
    if(!chain || !network || atOrAfter === null) return null;

    const db = ctx.indexerDb;
    const candidates = [];
    const onAnchor = anchorMatched(chain, ctx);
    const verifyMarkers = gateRegistry.activeAt(SUPERSEDER_QUORUM_KEY,
        ctx.network, ctx.coin, ctx.blockIndex, null);
    const anchoredMarkersActive = gateRegistry.activeAt(ANCHORED_MARKER_KEY,
        ctx.network, 'BTC', atOrAfter, null) &&
        typeof db.getValidAnchorCheckpointSuperseders === 'function';
    const anchoredMarkers = anchoredMarkersActive
        ? await db.getValidAnchorCheckpointSuperseders(chain, network, ctx.blockIndex)
        : [];

    // Source 1: locally parsed ANCHOR checkpoint sections (v0, and v3 from its flag day) whose quorum this node verified at parse
    // time. status 'valid' ONLY: 'unverified' means this node had no capability snapshot and
    // stored the row without checking a signature, which is exactly the unverified checkpoint
    // the check must never be handed.
    // Only a SUCCESSFUL empty read is an absence, which stalls. A read fault propagates, the
    // block is not committed and is retried, so a fault on one source never shrinks the
    // candidate set into a pick a healthy peer holding the same rows would not make.
    const versions = sectionVersions(ctx, atOrAfter);
    const anchors = onAnchor
        ? await db.getEarliestValidAnchorCheckpointAfterAnchor(versions, chain, network, atOrAfter)
        : await db.getEarliestValidAnchorCheckpoint(versions, chain, network, atOrAfter);
    for(const a of anchors) candidates.push(checkpointCandidate(a, 'anchor_actions'));

    // Source 2: the hub-mirrored state_checkpoints copy, re-verified here. More than one row is
    // read because the LOWEST qualifying height is what the rule wants and a row at that height
    // may fail re-verification, in which case the next candidate up is the honest pick rather
    // than a stall. Bounded, because this runs inside the block loop. A read fault here
    // propagates for the same reason as Source 1's.
    const mirrored = onAnchor
        ? await db.getMirroredStateCheckpointCandidatesAfterAnchor(chain, network, atOrAfter)
        : await db.getMirroredStateCheckpointCandidates(chain, network, atOrAfter);
    // One verified mirrored candidate at the lowest qualifying height is all the rule can
    // use; the rows are already ordered, so the first that verifies is that height's pick.
    const mirror = await firstVerifiedMirror(mirrored, db, row.transfer_id,
        anchoredMarkersActive, verifyMarkers);
    if(mirror) candidates.push(mirror);

    const usable = candidates.filter(c => c.block_index !== null && c.checkpoint_seq !== null &&
                                          (!onAnchor || c.snapshot_block !== null) &&
                                          (!anchoredMarkersActive || supersededBySeq(c, anchoredMarkers) === null));
    if(usable.length === 0) return null;
    if(onAnchor)
        usable.sort((a, b) => (a.snapshot_block - b.snapshot_block) || (b.checkpoint_seq - a.checkpoint_seq));
    else
        usable.sort((a, b) => (a.block_index - b.block_index) || (b.checkpoint_seq - a.checkpoint_seq));
    return usable[0];
}

module.exports = { ANCHOR_SECTION_VERSION, V3_SECTION_KEY, CHECKPOINT_SUPERSEDE_KEY, SUPERSEDER_QUORUM_KEY,
                   ANCHORED_MARKER_KEY,
                   height, checkpointCanonical, verifyCheckpointQuorum, selectCheckpoint };
