/*
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC, https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available; contact
 * legal@dankest.llc.
 */

'use strict';

// Whether one mirrored capability snapshot read would land on rows held out of the
// mirror for a pending checkpoint proof (hub_db_sync/barriers/capability_proof.js).
//
// The block loop no longer waits on every held row before a block. The snapshot a block
// reads is keyed by a BTC height carried inside its transactions (a price or attestation
// batch anchor, a match or call snapshot_block), and a landing-chain height says nothing
// about it, so the only exact place to decide is the read itself. A held row is absent
// from the mirror, so a read of its (snapshot_block, capability) would see a partial set
// and reach a quorum verdict its peers do not.
//
// Overflowed rows are not tracked by key, so an armed overflow means any snapshot may be
// held: every read counts as held until the overflow re-page clears it, which is what the
// whole-set barrier did before.

const { canonicalBlockHeight } = require('../../hub/hub_db_sync/apply/canonical_height.js');
const { getLogger } = require('../../observability/index.js');
const gateRegistry = require('../gate_registry.js');

const CAPABILITY_PROOF_DEFERRED = 'CAPABILITY_PROOF_DEFERRED';
const COVERAGE_FAIL_CLOSED_KEY =
    'capability_coverage_fail_closed_activation.CAPABILITY_COVERAGE_FAIL_CLOSED_ACTIVATION';

// Stake-checked capabilities the hub's coverage watermark covers: an unmirrored row reads as
// stake 0 and the ATTEST or PRICE verdict is terminal, so an uncovered read waits instead.
const COVERAGE_CAPABILITIES = new Set(['attestation', 'price']);

// The node-local alarm threshold for one coverage stall. Above the fail-closed activation it
// never releases a read; existing wedge-once and readiness handling own the liveness failure.
// Below activation it remains the legacy lapse boundary byte for byte.
const COVERAGE_HOLD_MAX_MS = 15 * 60 * 1000;

// Hold while an advertising hub has not covered the anchor (above its entry, or no entry).
// Node-local and bounded by the BTC tip the hub sends, so a junk anchor never holds; at or
// below coverage the verdict stays a pure function of chain data and the anchor.
function capabilityCoverageShort(sync, capability, snapshotBlock){
    if(!sync || !sync.enabled || typeof sync.capabilityCoverageAdvertised !== 'function') return false;
    if(!COVERAGE_CAPABILITIES.has(String(capability)) || !sync.capabilityCoverageAdvertised()) return false;
    let anchor = canonicalBlockHeight(snapshotBlock);
    let tip = sync.hubBtcTip();
    if(anchor === null || tip === null || anchor > tip) return false;
    let covered = sync.capabilityCoverageHeight();
    return covered === null || anchor > covered;
}

// Bound one coverage stall. Its clock starts at the first short read and runs across every
// anchor held until coverage reaches the highest of them, so a block reading two anchors
// pays it once. At the bound the hold lapses with one alarm, and nothing holds again until
// coverage reaches the lapsed anchor, so a hub that never advances costs one bound in all.
function coverageHoldWithinBound(sync, anchor, now){
    let covered = sync.capabilityCoverageHeight();
    let reached = h => covered !== null && covered >= h;
    if(Number.isSafeInteger(sync._coverageHoldLapsed)){
        if(!reached(sync._coverageHoldLapsed)) return false;
        sync._coverageHoldLapsed = null;
    }
    let hold = sync._coverageHold;
    if(!hold || reached(hold.anchor)) hold = { since: now, anchor: anchor };
    hold.anchor = Math.max(hold.anchor, anchor);
    sync._coverageHold = hold;
    if(now - hold.since < COVERAGE_HOLD_MAX_MS) return true;
    sync._coverageHold = null;
    sync._coverageHoldLapsed = hold.anchor;
    getLogger().error('HubDbSync: capability coverage hold lapsed after ' + Math.round((now - hold.since) / 1000) +
        's, with the hub coverage at ' + (covered === null ? 'none' : covered) + ' below anchor ' + hold.anchor +
        '. Stake reads now take the ordinary verdict path, which can judge a set that has not mirrored in, ' +
        'until the hub coverage reaches that anchor. Check the hub capability coverage mark.');
    return false;
}

// Record one post-activation coverage stall and raise one alarm after the diagnostic bound.
// Elapsed time can change only the alarm latch, never whether the read stays held.
function noteFailClosedCoverageHold(sync, anchor, now){
    let covered = sync.capabilityCoverageHeight();
    let reached = h => covered !== null && covered >= h;
    let hold = sync._coverageHold;
    if(!hold || reached(hold.anchor)) hold = { since: now, anchor: anchor, alarmed: false };
    hold.anchor = Math.max(hold.anchor, anchor);
    if(!hold.alarmed && now - hold.since >= COVERAGE_HOLD_MAX_MS){
        hold.alarmed = true;
        getLogger().error('HubDbSync: capability coverage hold remains fail-closed after ' +
            Math.round((now - hold.since) / 1000) + 's, with the hub coverage at ' +
            (covered === null ? 'none' : covered) + ' below anchor ' + hold.anchor +
            '. The block keeps deferring until capability coverage reaches the anchor.');
    }
    sync._coverageHold = hold;
}

/**
 * @param {object|null} sync the HubDbSync client, or null when this node mirrors nothing
 * @param {string} capability the capability the read resolves
 * @param {number|string} snapshotBlock the BTC snapshot_block the read keys on
 * @param {number|string} blockIndex the processing chain block that selects the activation
 * @returns {boolean} true when the read must not run yet
 */
function capabilityReadHeld(sync, capability, snapshotBlock, blockIndex){
    if(!sync || !sync.enabled) return false;
    if(capabilityCoverageShort(sync, capability, snapshotBlock)){
        let anchor = canonicalBlockHeight(snapshotBlock);
        let failClosed = gateRegistry.activeAt(COVERAGE_FAIL_CLOSED_KEY,
            sync.network, sync.coin, blockIndex == null ? 0 : blockIndex, null);
        if(failClosed){
            noteFailClosedCoverageHold(sync, anchor, Date.now());
            return true;
        }
        if(coverageHoldWithinBound(sync, anchor, Date.now())) return true;
    }
    if(sync._capabilityProofOverflow) return true;
    let holds = sync._capabilityProofHolds;
    if(!(holds instanceof Map) || holds.size === 0) return false;
    let block = Number(snapshotBlock);
    for(let row of holds.values()){
        if(!row) continue;
        if(String(row.capability) !== String(capability)) continue;
        // A hold whose height does not parse cannot be ruled out, so it counts.
        let heldAt = Number(row.snapshot_block);
        if(!Number.isFinite(heldAt) || !Number.isFinite(block) || heldAt === block) return true;
    }
    return false;
}

module.exports = { CAPABILITY_PROOF_DEFERRED, COVERAGE_HOLD_MAX_MS, capabilityReadHeld, capabilityCoverageShort };
