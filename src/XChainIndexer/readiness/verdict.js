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
 * XChain Indexer - Readiness verdict
 *
 * Whether this indexer is SERVING current chain state, as distinct from whether
 * its process is alive. GET /status keeps the liveness contract the container
 * healthcheck and its autoheal loop read (503 only on a DB fault or a wedge a
 * restart can clear). GET /ready, and the `ready` / `notReadyReasons` fields on
 * /status, report this verdict instead.
 *
 * The split exists because the faults below survive a restart. A decoder REORG_HALT
 * marker is released only by an operator clear, a block held behind a proof or mirror
 * barrier re-arms on the same block after a reboot, and a restart resets
 * lastBlockCommittedAt to null, which stallWedged() reads as "slow initial catch-up"
 * forever after. Gating liveness on any of them would restart-loop the container
 * without fixing anything, so they lived only in log lines and the JSON-RPC health
 * payload while /status and docker health both read healthy. The roll-call and
 * capability proof waits are the one bounded exception: past proofWaitGraceMs they
 * wedge once, for a restart that can clear in-memory proof state, and after it the
 * null lastBlockCommittedAt leaves them to this verdict alone.
 *
 * Pure: hashes nothing, gates no wait, changes no consensus value.
 *
 ********************************************************************/

'use strict';

// How long the indexer may sit behind a known tip without committing a block before
// it is not ready. Readiness, not liveness, so it is generous: well past the stall grace
// and the price-landing grace, so a slow block or an ordinary barrier defer never reads
// as not ready, while a block that has not moved for ten minutes with work waiting does.
const READY_NO_COMMIT_DEFAULT_MS = 600000;
const CHAIN_TIP_TTL_DEFAULT_MS = 15000;
const CHAIN_TIP_TIMEOUT_DEFAULT_MS = 1500;

// Blocks between this indexer and the furthest tip it knows about, or null when no tip
// is known. decoderLag is decoder tip minus indexer height; chainLag is the coin node tip
// (via the utxo tracker) minus indexer height. The chain tip is the one that still moves
// while the decoder is halted, which is why both are read.
function blocksBehind(decoderLag, chainLag){
    let known = [decoderLag, chainLag].filter((v) => Number.isFinite(v));
    if(known.length === 0) return null;
    return Math.max(0, ...known);
}

// Preserve the first observation of one lag episode. A commit newer than the
// stored observation proves that episode made progress, even if no probe saw lag 0.
function nextBehindSince(previous, behind, now, lastBlockCommittedAt){
    let validPrevious = Number.isFinite(previous) && previous > 0;
    let committedAfter = validPrevious && Number.isFinite(lastBlockCommittedAt)
        && lastBlockCommittedAt > previous;
    if(behind == null) return committedAfter ? null : (previous || null);
    if(behind <= 0) return null;
    return (!validPrevious || committedAfter) ? now : previous;
}

// The lag that drives nextBehindSince. A stale chain tip is unknown, not caught up: a
// positive decoder lag is still a known lower bound, but a decoder level with the
// indexer says nothing about the chain, so it keeps the episode instead of ending it.
function episodeBehind(decoderLag, chainLag, chainTipStale){
    if(chainTipStale === true)
        return (Number.isFinite(decoderLag) && decoderLag > 0) ? decoderLag : null;
    return blocksBehind(decoderLag, chainLag);
}

// The readiness verdict. Every input is a plain value so the rule is testable without
// a block loop. Returns { ready, reasons, behind, noCommitForMs, behindNoCommitForMs,
// chainTipStaleForMs, chainLagKnown }, where reasons lists every condition that holds:
//   indexer_db_unreachable - the committed height cannot be read.
//   wedged                 - the liveness wedge (stallClass 'wedged').
//   poll_silent            - the block-poll loop has stopped iterating.
//   decoder_reorg_halt     - the paired decoder carries a live REORG_HALT marker, or
//                            no halt probe has completed a read yet. The latter fails
//                            closed and is identified by the response's unverified
//                            stallReason while decoderReorgHalted remains false.
//   barrier_ceiling_exceeded - one block has been held behind a barrier for longer
//                            than its named ceiling.
//   behind_tip_no_commit   - behind a known tip for noCommitMs without a commit, including
//                            an episode first observed against a known tip and kept open
//                            after that tip source goes stale.
//   chain_tip_stale        - the configured tip source has stayed stale for a full
//                            readiness window, so current state is unverified.
// A future-stamped block wait is never behind_tip_no_commit: consensus forbids
// committing that block yet, so the indexer holds everything it may hold. Its
// clear instant also starts a fresh readiness window once the wait has lapsed.
// That exemption does not cover chain_tip_stale: waiting on block time says nothing
// about whether the configured tip source is reachable.
function readinessVerdict(input){
    let {
        now, indexerDbUnreachable, wedged, pollSilent, decoderReorgHalted,
        barrierCeilingExceeded, decoderLag, chainLag, chainTipStale, chainTipStaleSince,
        waitingOnFutureBlock, futureWaitClearsAt, lastBlockCommittedAt, startedAt,
        behindSince, noCommitMs
    } = input || {};
    let reasons = [];
    if(indexerDbUnreachable) reasons.push('indexer_db_unreachable');
    if(wedged) reasons.push('wedged');
    if(pollSilent) reasons.push('poll_silent');
    if(decoderReorgHalted) reasons.push('decoder_reorg_halt');
    if(barrierCeilingExceeded) reasons.push('barrier_ceiling_exceeded');

    let behind = blocksBehind(decoderLag, chainLag);
    let episodeCarried = chainTipStale === true && Number.isFinite(behindSince) && behindSince > 0;
    // Since boot when nothing has committed: a restart must not reset the clock to
    // "never judged", which is the hole stallWedged() has by design.
    let progressAt = Number.isFinite(lastBlockCommittedAt) && lastBlockCommittedAt > 0
        ? lastBlockCommittedAt
        : (Number.isFinite(startedAt) && startedAt > 0 ? startedAt : null);
    let noCommitForMs = (progressAt != null && Number.isFinite(now)) ? Math.max(0, now - progressAt) : null;
    let behindWindowAt = Number.isFinite(behindSince) && behindSince > 0
        ? Math.max(progressAt || 0, behindSince)
        : progressAt;
    if(Number.isFinite(futureWaitClearsAt) && futureWaitClearsAt > 0)
        behindWindowAt = Math.max(behindWindowAt || 0, futureWaitClearsAt);
    let behindNoCommitForMs = (behindWindowAt != null && Number.isFinite(now))
        ? Math.max(0, now - behindWindowAt)
        : null;
    let chainTipStaleForMs = chainTipStale && Number.isFinite(chainTipStaleSince)
        && Number.isFinite(now) ? Math.max(0, now - chainTipStaleSince) : null;
    if(((behind != null && behind > 0) || episodeCarried) && !waitingOnFutureBlock
       && Number.isFinite(noCommitMs) && noCommitMs > 0
       && behindNoCommitForMs != null && behindNoCommitForMs > noCommitMs)
        reasons.push('behind_tip_no_commit');
    if(chainTipStale
       && Number.isFinite(noCommitMs) && noCommitMs > 0
       && chainTipStaleForMs != null && chainTipStaleForMs > noCommitMs)
        reasons.push('chain_tip_stale');

    return { ready: reasons.length === 0, reasons: reasons, behind: behind,
             noCommitForMs: noCommitForMs, behindNoCommitForMs: behindNoCommitForMs,
             chainTipStaleForMs: chainTipStaleForMs, chainLagKnown: Number.isFinite(chainLag) };
}

// Resolve an operational millisecond setting without allowing a malformed value to
// silently disable its timeout or cache.
function resolvePositiveIntMs(raw, defaultMs){
    let parsed = Number(raw);
    if(raw === undefined || raw === null || raw === '' || !Number.isSafeInteger(parsed) || parsed <= 0)
        return defaultMs;
    return parsed;
}

function resolveReadyNoCommitMs(raw){
    return resolvePositiveIntMs(raw, READY_NO_COMMIT_DEFAULT_MS);
}

module.exports = { READY_NO_COMMIT_DEFAULT_MS, CHAIN_TIP_TTL_DEFAULT_MS, CHAIN_TIP_TIMEOUT_DEFAULT_MS,
                   blocksBehind, episodeBehind, nextBehindSince, readinessVerdict, resolvePositiveIntMs,
                   resolveReadyNoCommitMs };
