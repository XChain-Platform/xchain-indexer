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
 * getarchiveanchor: the content-addressed archive-head read, plus the chunk-set
 * helpers the head, the chunk gate and recovery all share.
 *
 * Its own file because it is keyed on a batch's CONTENT (crc32 + match_count, and
 * optionally the publishing address) rather than on a checkpoint or a transaction, and
 * because the reassembly helpers below are consumed by three separate paths (the
 * head-side gate, the chunk-side gate and bin/recovery.js) that must not drift on
 * completeness or byte order.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../../consensus/gate_registry.js');
const rpcParams = require('../../../api/rpc/params.js');
const { ANCHOR_KEY_MAX_LENGTH } = require('../../../db/anchor_sql.js');
const { isRootArchiveHead } = require('../../../db/anchors/archive_head_pick.js');
const { anchorKeyTextOk } = require('./action_query.js');

const ARCHIVE_ORPHAN_GEOMETRY_GATE =
    'archive_orphan_geometry_activation.ARCHIVE_ORPHAN_GEOMETRY_ACTIVATION';

// A batch CRC used as a content key: 8 lowercase hex digits. For a v1 head,
// validate.js readHeadFields lowercases BATCH_CRC32 before storage. The v3 fold keeps
// the wire token, which validateHeadShape shape-checks as lowercase.
const ARCHIVE_CRC_RE = /^[0-9a-f]{8}$/;
const ARCHIVE_ROOT_RE = /^[0-9a-f]{64}$/;

// Before a head's geometry is available, preserve the earliest row for each
// (chunk_index, total_chunks) pair. This keeps a later correct-geometry row visible
// to recovery even when an earlier orphan occupied the same index. Once callers
// supply the head total, collapse to one row per index after optionally removing
// rows whose declared geometry differs. Query order keeps every tie-break on the
// lowest action_index.
function dedupeArchiveChunks(rows, totalChunks, ignoreMismatchedTotal) {
    let headTotalKnown = totalChunks !== undefined && totalChunks !== null;
    let byIndex = new Map();
    for (let r of (rows || [])) {
        if(headTotalKnown && ignoreMismatchedTotal && r.total_chunks != null &&
           Number(r.total_chunks) !== Number(totalChunks)) continue;
        let index = Number(r.chunk_index);
        let key = headTotalKnown ? index : index + ':' + String(r.total_chunks);
        if (!byIndex.has(key)) byIndex.set(key, r);
    }
    return Array.from(byIndex.values());
}

function archiveOrphanGeometryActive(config, blockIndexDoge) {
    return gateRegistry.activeAt(ARCHIVE_ORPHAN_GEOMETRY_GATE,
        config && config['NETWORK'], 'DOGE', Number(blockIndexDoge), null);
}

// Exact index-coverage completeness for a reassembled archive batch. Given the
// continuation-chunk rows and the head's TOTAL_CHUNKS, returns the rows for indices
// 1..totalChunks-1 in ascending index order when the set covers that range EXACTLY,
// else null. Out-of-range indices (< 1 or >= totalChunks) are DROPPED rather than
// counted: a bare length test (chunks.length === totalChunks-1) both accepted a set
// missing a real in-range index but padded to length by a stray out-of-range orphan
// chunk (which then corrupts the reassembled byte order and the CRC verdict) and
// blocked a genuinely complete set that an extra stray chunk pushed over the count.
// When recovery supplies geometry variants for one index, mismatches are removed
// before the lowest-action-index tie-break. Shared by the head-side gate, the
// chunk-side gate, and recovery so the three paths cannot drift on completeness or
// byte order. Recovery defaults this filter on because it re-verifies stored data;
// live callers pass the activation verdict explicitly.
function archiveChunkCoverage(chunks, totalChunks, ignoreMismatchedTotal = true) {
    let need = Number(totalChunks) - 1;
    if (!(need >= 1)) return null;
    let byIndex = new Map();
    for (let c of (chunks || [])) {
        if(ignoreMismatchedTotal && c.total_chunks != null &&
           Number(c.total_chunks) !== Number(totalChunks)) continue;
        let i = Number(c.chunk_index);
        if (i >= 1 && i <= need && !byIndex.has(i)) byIndex.set(i, c);
    }
    if (byIndex.size !== need) return null;
    let ordered = [];
    for (let i = 1; i <= need; i++) ordered.push(byIndex.get(i));
    return ordered;
}

// An author is a string no wider than the address column it is compared with.
function authorTextOk(author) {
    return !rpcParams.string(author, { name: 'author', maxLength: ANCHOR_KEY_MAX_LENGTH.author }).error;
}

// Validate a getarchiveanchor request.
//
// An author-only request returns {ok:true, author, author_only:true}. Every
// content-key field must be omitted so a partial content lookup cannot be mistaken
// for the publisher sequence lookup.
//
// A content request returns the normalized content key and optional author.
// Invalid requests return {ok:false, error}.
//
// For a content request, batch_crc32 and match_count are required parts of the
// question. Without both, a different batch in the same checkpoint could answer
// yes and cause the publisher to discard its own unpublished matches.
//
// The optional content-request author asks whether this publisher sent the batch.
// Without that scope, a copied head could answer yes even though its publisher never
// sent the chunks, causing the original publisher to strand the archive.
function validateArchiveAnchorParams({ chain, network, block_index, checkpoint_seq, batch_crc32, match_count, author }) {
    // Accept the publisher-only request only when every content-key field is omitted.
    let authorOnly = chain === undefined && network === undefined && block_index === undefined &&
                     checkpoint_seq === undefined && batch_crc32 === undefined && match_count === undefined;
    if (authorOnly && typeof author === 'string' && author !== '') {
        if (!authorTextOk(author)) return { ok: false, error: 'author must be a string address' };
        return { ok: true, author, author_only: true };
    }
    if (!anchorKeyTextOk(chain, network))
        return { ok: false, error: 'chain and network are required strings' };
    let bi = rpcParams.integer(block_index, { name: 'block_index', min: 0 });
    let cs = rpcParams.integer(checkpoint_seq, { name: 'checkpoint_seq', min: 0 });
    if (bi.error || cs.error)
        return { ok: false, error: 'block_index and checkpoint_seq must be non-negative integers' };
    if (typeof batch_crc32 !== 'string' || !ARCHIVE_CRC_RE.test(batch_crc32.toLowerCase()))
        return { ok: false, error: 'batch_crc32 must be an 8-character hex string' };
    let mc = rpcParams.integer(match_count, { name: 'match_count', min: 0 });
    if (mc.error)
        return { ok: false, error: 'match_count must be a non-negative integer' };
    let wantAuthor = null;
    if (author !== undefined && author !== null && author !== '') {
        if (!authorTextOk(author)) return { ok: false, error: 'author must be a string address' };
        wantAuthor = author;
    }
    return { ok: true, block_index: bi.value, checkpoint_seq: cs.value,
             batch_crc32: batch_crc32.toLowerCase(), match_count: mc.value, author: wantAuthor };
}

function validateArchiveRootParams({ chain, network, block_index, checkpoint_seq, row_root, row_count, author }) {
    if(!anchorKeyTextOk(chain, network))
        return { ok: false, error: 'chain and network are required strings' };
    const bi = rpcParams.integer(block_index, { name: 'block_index', min: 0 });
    const cs = rpcParams.integer(checkpoint_seq, { name: 'checkpoint_seq', min: 0 });
    const rc = rpcParams.integer(row_count, { name: 'row_count', min: 1 });
    if(bi.error || cs.error)
        return { ok: false, error: 'block_index and checkpoint_seq must be non-negative integers' };
    if(typeof row_root !== 'string' || !ARCHIVE_ROOT_RE.test(row_root))
        return { ok: false, error: 'row_root must be a 64-character lower-case hex string' };
    if(rc.error) return { ok: false, error: 'row_count must be a positive integer' };
    let wantAuthor = null;
    if(author !== undefined && author !== null && author !== ''){
        if(!authorTextOk(author)) return { ok: false, error: 'author must be a string address' };
        wantAuthor = author;
    }
    return { ok: true, block_index: bi.value, checkpoint_seq: cs.value,
        row_root, row_count: rc.value, author: wantAuthor };
}

function sameStoredSignatures(left, right) {
    return left.validator_signatures != null && right.validator_signatures != null &&
        String(left.validator_signatures) === String(right.validator_signatures);
}

function deriveFoldWrapper(rows, archive) {
    if (!archive || Number(archive.version) !== 3 || archive.chain != null) return archive;
    let matches = (rows || []).filter(row =>
        Number(row.version) === 3 && row.chain != null &&
        Number(row.action_index) === Number(archive.action_index) &&
        sameStoredSignatures(row, archive));
    if (matches.length !== 1) return archive;
    let wrapper = matches[0];
    return Object.assign({}, archive, {
        chain: wrapper.chain,
        network: wrapper.network,
        block_index: wrapper.block_index,
        checkpoint_seq: wrapper.checkpoint_seq,
        snapshot_block: wrapper.snapshot_block
    });
}

// Pick the archive head a caller asked for from an ARCHIVE_ANCHOR_BY_CONTENT_SQL
// result. Rows arrive action_index ASC, so with no author filter the EARLIEST head
// wins, the same canonical-head rule getAnchorV1ByBatchSeq and ARCHIVE_HEAD_AUTHOR_SQL
// use (a later copy of a batch never supersedes the row that first published it).
// A supplied author narrows to that publisher's own head; a row whose author could
// not be resolved (source null) compares unequal and is skipped, which is fail-closed
// (the caller sees "absent" and publishes, rather than adopting a head it cannot
// attribute). Address comparison is exact, not case-folded: base58/bech32 addresses
// are case-significant in the first form and canonically lowercase in the second, so
// folding could equate two different addresses.
function selectArchiveHeadRow(rows, filter) {
    let f = filter || {};
    let allRows = Array.isArray(rows) ? rows : [];
    let candidates = allRows.filter(row =>
        row.match_batch_seq != null && Number(row.version) !== 2);
    if (f.author) candidates = candidates.filter(r => r.source != null && String(r.source) === String(f.author));
    return candidates.length > 0 ? deriveFoldWrapper(allRows, candidates[0]) : null;
}

// The continuation-chunk indexes present for a head, as a sorted array. `chunkRows`
// is a deduped ARCHIVE_CHUNK_SET_BY_AUTHOR_SQL result (v2 rows only; chunk 0 rides in
// the head itself, so it is reported present whenever the head is). Indexes at or
// above a valid head total are not part of the batch and are left out, the same
// range archiveChunkCoverage counts.
function presentChunkIndexes(head, chunkRows) {
    if(isRootArchiveHead(head)) return [];
    let total = Number(head && head.total_chunks);
    let bounded = Number.isInteger(total) && total > 0;
    let present = new Set([0]);
    for (let r of (chunkRows || [])) {
        let i = Number(r.chunk_index);
        if (Number.isInteger(i) && i > 0 && (!bounded || i < total)) present.add(i);
    }
    return Array.from(present).sort((a, b) => a - b);
}

// Whether every declared index of the head's batch is on-chain. Chunk 0 rides in the
// head, so a one-chunk batch is complete with the head alone; otherwise the verdict
// is archiveChunkCoverage under the same geometry rule the consensus gates apply at
// the head's DOGE height, so the RPC and the reassembly paths cannot disagree. A
// non-integer or non-positive total_chunks (a malformed head) is never complete.
function archiveBatchComplete(config, head, chunkRows) {
    if(isRootArchiveHead(head)) return true;
    let total = Number(head.total_chunks);
    if (!Number.isInteger(total) || total < 1) return false;
    if (total === 1) return true;
    let ignoreMismatchedTotal = archiveOrphanGeometryActive(config, head.block_index_doge);
    return archiveChunkCoverage(chunkRows, total, ignoreMismatchedTotal) !== null;
}

// Map a content-addressed head row (or null) plus its chunk set into the RPC response.
// Confirmations are DOGE-relative depth, computed exactly as buildAnchorActionResponse
// does, so the two anchor reads cannot drift on the "deeper than tip / not finite"
// edges.
//
// `chunks_present` and `chunks_complete` exist so the hub can resume a PARTIALLY
// published archive: the head landing and the continuation chunks landing are separate
// broadcasts, and a crash between them leaves a head on-chain with chunks missing.
// Without per-chunk resolution the hub could only choose between re-sending every
// chunk (paying again for the ones that landed) and skipping the batch (stranding it).
function buildArchiveAnchorResponse(config, latest, head, chunkRows) {
    let coin    = config['COIN'];
    let network = config['NETWORK'];
    if (!head) {
        return { coin, network, exists: false, latest_block_index: latest, confirmations: 0,
                 chunks_present: [], chunks_complete: false };
    }
    let latestNum = Number(latest);
    let dogeBlock = Number(head.block_index_doge);
    let confirmations = (Number.isFinite(latestNum) && Number.isFinite(dogeBlock) && latestNum >= dogeBlock)
        ? (latestNum - dogeBlock + 1) : 0;
    let total   = Number(head.total_chunks);
    let present = presentChunkIndexes(head, chunkRows);
    let complete = archiveBatchComplete(config, head, chunkRows);
    return {
        coin, network,
        exists:             true,
        status:             head.status,                   // 'valid' | 'unverified' | 'invalid: ...'
        version:            Number(head.version),
        txid:               head.txid ? String(head.txid).toLowerCase() : null,
        // The publishing address this head is attributed to; null when the action
        // linkage is missing. A caller that supplied `author` already knows it matches.
        author:             head.source != null ? String(head.source) : null,
        checkpoint_chain:   head.chain,
        checkpoint_network: head.network,
        block_index:        Number(head.block_index),
        checkpoint_seq:     Number(head.checkpoint_seq),
        snapshot_block:     (head.snapshot_block != null) ? Number(head.snapshot_block) : null,
        // The seq the batch actually landed under, which is exactly what the caller
        // could not know: it is how a resuming publisher addresses the chunk slots of
        // a batch its own process allocated a different seq for.
        match_batch_seq:    (head.match_batch_seq != null) ? Number(head.match_batch_seq) : null,
        match_count:        (head.match_count != null) ? Number(head.match_count) : null,
        row_count:          (head.row_count != null) ? Number(head.row_count) : null,
        row_root:           head.row_root != null ? String(head.row_root).toLowerCase() : null,
        batch_crc32:        head.batch_crc32 != null ? String(head.batch_crc32).toLowerCase() : null,
        total_chunks:       Number.isFinite(total) ? total : null,
        chunks_present:     present,
        chunks_complete:    complete,
        block_index_doge:   dogeBlock,
        latest_block_index: latest,
        confirmations:      confirmations
    };
}

module.exports = {
    ARCHIVE_CRC_RE, ARCHIVE_ROOT_RE, ARCHIVE_ORPHAN_GEOMETRY_GATE,
    dedupeArchiveChunks, archiveOrphanGeometryActive, archiveChunkCoverage,
    validateArchiveAnchorParams, validateArchiveRootParams,
    deriveFoldWrapper, selectArchiveHeadRow, presentChunkIndexes,
    buildArchiveAnchorResponse
};
