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
 * XChain Indexer - Hub DB Sync Client: many-block capability proof requests
 *
 * A bootstrap flush proves every (snapshot block, capability) it holds. One request
 * per pair spends one hub budget slot each, so a copy past the proof gate ran at the
 * budget's rate. Here one request asks the hub's capability_snapshot_proofs route for
 * up to BATCH_BLOCKS blocks of one capability, and each block's item is rebuilt into
 * the single-block route's response shape, so the verifier judges exactly what it
 * judged before. A hub without the route (404) or whose BTC indexer lacks the method
 * (501) is remembered and served by the single-block route instead.
 *
 * Vendored byte-identical into xchain-explorer by bin/sync-hub-mirror-client.sh:
 * edit the xchain-indexer copy.
 *
 ********************************************************************/

const BATCH_PATH = '/hub-db/snapshot/capability_snapshot_proofs';
const BATCH_BLOCKS = 32;
const BATCH_RETRY_MS = 10 * 60 * 1000;
// A block the hub deferred twice in a row is answered as unavailable, not asked again.
const BATCH_DEFER_LIMIT = 2;

// Rows of these capabilities are proven against another capability's stakes, as
// judgeMirrorResolvedRow does, so they share that capability's proof requests.
const PROOF_CAPABILITY = Object.freeze({ archive_publish: 'oracle_publish' });

function proofCapability(capability) {
    return Object.prototype.hasOwnProperty.call(PROOF_CAPABILITY, capability)
        ? PROOF_CAPABILITY[capability] : String(capability);
}

function batchRequestPath(capability, blocks, pubkeys) {
    return BATCH_PATH + '?capability=' + encodeURIComponent(String(capability)) +
        '&snapshot_blocks=' + encodeURIComponent(blocks.map(String).join(',')) +
        '&pubkeys=' + encodeURIComponent(pubkeys.map(String).join(','));
}

function statusError(status) {
    const error = new Error('HTTP ' + status);
    error.statusCode = status;
    return error;
}

const UNSUPPORTED = Object.freeze({ unsupported: true });
const DEFERRED = Object.freeze({ deferred: true });

// One block's outcome from a batch answer: the single route's response, its error, or DEFERRED.
function itemOutcome(capability, body, item) {
    if (!item || typeof item !== 'object') return { error: statusError(503) };
    if (item.error === 'SNAPSHOT_NOT_YET_CHECKPOINTED') return { error: statusError(404) };
    if (item.error === 'DEFERRED') return DEFERRED;
    const group = Number.isSafeInteger(item.group) ? body.groups[item.group] : null;
    if (item.error || !group || typeof group !== 'object' || !item.checkpoint)
        return { error: statusError(503) };
    return {
        response: {
            snapshot_block: item.snapshot_block,
            capability,
            checkpoint: item.checkpoint,
            proof: {
                chain: body.chain,
                network: body.network,
                block_index: item.block_index,
                sub_roots: item.sub_roots,
                members: group.members,
                total: group.total,
                total_proof: group.total_proof,
            },
        },
    };
}

// Outcomes keyed by String(block) for every requested block; a block the answer omits is unavailable.
function batchOutcomes(capability, blocks, body) {
    const outcomes = new Map();
    const wellFormed = body && typeof body === 'object' && body.capability === capability &&
        Array.isArray(body.items) && Array.isArray(body.groups);
    if (!wellFormed) {
        for (const block of blocks) outcomes.set(String(block), UNSUPPORTED);
        return outcomes;
    }
    const items = new Map(body.items.map(item => [String(item && item.snapshot_block), item]));
    for (const block of blocks) outcomes.set(String(block), itemOutcome(capability, body, items.get(String(block))));
    return outcomes;
}

// The next request's blocks: this one first, then later unrequested ones, up to BATCH_BLOCKS.
function nextRequestBlocks(blocks, block, requested) {
    const picked = [block];
    for (const candidate of blocks) {
        if (picked.length >= BATCH_BLOCKS) break;
        if (Number(candidate) > Number(block) && !requested.has(String(candidate))) picked.push(candidate);
    }
    return picked;
}

// A per-flush loader for one capability and one pubkey chunk. load(block, own, setCount)
// resolves the single-route response for `block`, asking the hub for many blocks per
// request, and falls back to the single route for `own` keys when the batch route is
// unsupported, reporting that smaller key count through setCount.
function createProofLoader(sync, capability, blocks, pubkeys) {
    const requested = new Map();
    const deferrals = new Map();
    function request(block) {
        const picked = nextRequestBlocks(blocks, block, requested);
        const pending = sync.fetchCapabilitySnapshotProofsBatch(capability, picked, pubkeys);
        for (const item of picked) {
            const outcome = pending.then(outcomes => outcomes.get(String(item)));
            // A block whose rows all turn out mirrored never reads its outcome.
            outcome.catch(() => {});
            requested.set(String(item), outcome);
        }
    }
    function direct(block, own, setCount) {
        setCount(own.length);
        return sync.fetchCapabilitySnapshotProofDirect(block, capability, own);
    }
    async function load(block, own, setCount) {
        if (sync.capabilityProofBatchUnsupported()) return direct(block, own, setCount);
        if (!requested.has(String(block))) request(block);
        const outcome = await requested.get(String(block));
        if (outcome === UNSUPPORTED) return direct(block, own, setCount);
        if (outcome === DEFERRED) {
            const count = (deferrals.get(String(block)) || 0) + 1;
            deferrals.set(String(block), count);
            requested.delete(String(block));
            if (count >= BATCH_DEFER_LIMIT) throw statusError(503);
            return load(block, own, setCount);
        }
        if (outcome.error) throw outcome.error;
        return outcome.response;
    }
    return load;
}

module.exports = {
    BATCH_BLOCKS, BATCH_RETRY_MS, UNSUPPORTED,
    proofCapability, batchRequestPath, batchOutcomes, createProofLoader,
};
