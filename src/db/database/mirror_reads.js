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
 * XChain Indexer - Database class part: mirror binding and archive reads
 *
 * Hub-mirror binding (the mirror connection and the admission-height clause) and the
 * archive anchor chunk and head reads.
 *
 * A part of the Database class body: db/index.js installs it onto Database.prototype,
 * non-enumerable and in the order the class declared it, so call sites stay
 * this.db.<method>().
 *
 ********************************************************************/

// Strict, as the class body these methods came from was.
'use strict';

// The mirror-admission flag day, CONSUMER side (the time-keyed mirror barrier family): above
// it the mirrored selects bind rows by their signed admission height instead of by the clock.
const { isMirrorAdmissionConsumerActive } = require('../../consensus/gates/mirror_admission_gate.js');
const { ARCHIVE_CHUNK_SET_SQL, ARCHIVE_CHUNK_SET_BY_AUTHOR_SQL, ARCHIVE_ANCHOR_BY_CONTENT_SQL,
        ARCHIVE_ANCHOR_BY_ROOT_SQL,
        selectArchiveHeadRow, dedupeArchiveChunks } = require('../../actions/anchor/anchor_action_query');
const archiveQuery = require('../../actions/anchor/anchor_action_query/archive_query.js');
const { archiveOrphanGeometryActive } = archiveQuery;
const { archiveHeadPickPredicate, foldArchiveHeadFloor } = require('../anchors/archive_head_pick.js');
const { fitsUtf8mb3 } = require('../utf8mb3.js');

module.exports = {

    // Connection for hub-mirrored tables (price_snapshots, oracle_prices,
    // cross_chain_matches, capability_snapshots). In distributed deployments these live in
    // the local hub-DB copy; single-host falls back to this indexer DB. Mirrors the
    // `(this.actions.hubDb || this.indexerDb)` idiom used at the oracle read sites.
    mirrorDb(){
        return (this.indexer && this.indexer.hubDb) ? this.indexer.hubDb : this;
    },

    // Whether this indexer binds mirrored rows by admission height at block B: the consumer
    // side of the mirror-admission flag day for (COIN, NETWORK). A caller that passes no
    // height reads as below the activation, which is today's clock form, so every existing
    // call shape keeps its meaning; the block loop's callers all pass their block index.
    mirrorAdmissionActiveAt(blockHeight){
        if(blockHeight === null || blockHeight === undefined) return false;
        return isMirrorAdmissionConsumerActive(this.config['COIN'], this.config['NETWORK'], blockHeight);
    },

    // This chain's admission column on the mirrored cross-chain tables, `admit_block_<c>` in
    // the hub's own DDL spelling, built from the configured coin and never from anything read
    // off the wire. The columns arrive with the indexer's dated admission migration; nothing
    // reads them below the activation height.
    admitColumn(){
        return 'admit_block_' + String(this.config['COIN'] || '').toLowerCase();
    },

    // The binding clause of a mirrored select at block B, with its bindings.
    //
    // Below the activation this is `effective_time <= ?`, byte for byte the text the select
    // has always issued, with one binding. Above it, the C33 form for this chain's column:
    //
    //   (admit_block_<c> IS NULL AND effective_time <= ?) OR (admit_block_<c> IS NOT NULL AND admit_block_<c> <= ?)
    //
    // wrapped in one more pair of parentheses so it composes under the select's own ANDs, and
    // NEVER a bare `admit_block_<c> <= ?`: a bare comparison on a nullable column evaluates to
    // NULL for every legacy row and silently drops it, the silent consensus change this file's
    // own eff_expiration case study documents. The IS NULL arm is the legacy-row rule and it
    // holds at every height, so a row finalized below the producer activation, and a row whose
    // map never named this chain, both bind exactly as they do today (C38).
    //
    // `alias` prefixes every column for a select that aliases its table; `column` overrides the
    // chain column for the one table that carries a single fixed column (attestation_responses,
    // BTC-only by its call-site guard). bridge_settle.js carries the same clause text for its
    // two selects and the admission-binding suite pins the two spellings equal.
    mirrorBindClause(blockTime, blockHeight, alias, column){
        let p   = alias ? alias + '.' : '';
        if(!this.mirrorAdmissionActiveAt(blockHeight))
            return { sql: p + 'effective_time <= ?', args: [blockTime] };
        let col = p + (column || this.admitColumn());
        return {
            sql:  '((' + col + ' IS NULL AND ' + p + 'effective_time <= ?) OR (' + col + ' IS NOT NULL AND ' + col + ' <= ?))',
            args: [blockTime, Number(blockHeight)]
        };
    },

    // The usable v2 continuation chunks stored for an archive batch: rejected
    // rows (status 'invalid: ...') are excluded and, once a head total is supplied,
    // the result is deduped to ONE row per chunk_index (lowest action_index wins,
    // deterministically). Recovery omits the total here so geometry variants survive
    // until its shared coverage check can select against the head.
    // anchor_actions stores a row for EVERY parsed ANCHOR (the verdict lives
    // in STATUS) and idx_anchor_batch is NON-unique, so a permissionless junk
    // v2 tx adds a countable row for an existing (batch, index): unfiltered,
    // that row inflated the readers' chunk counts - the duplicate guard then
    // stamped the LEGITIMATE chunk 'invalid: CHUNK_INDEX (duplicate)', the
    // live invalid_archive CRC check never fired, and AnchorRecovery threw
    // 'incomplete batch' forever (finding #2269). 'orphan' rows are KEPT: a
    // chunk that landed before its parent v1 carries legitimate archive
    // bytes. Mirrors rollback.js's valid-chunk self-join and the recovery.js
    // v1 status filter. #3075 added the authorship term and moved the whole
    // query into anchor_action_query.js (ARCHIVE_CHUNK_SET_SQL), which
    // recovery.verifyBatch now requires verbatim, so the two can no longer
    // drift by hand-copy: only chunks authored by the CANONICAL archive head
    // count, which is what stops a junk chunk broadcast BEFORE the head (stored
    // 'orphan', so it carries no rejection verdict of its own) from squatting a
    // slot and denying the batch permanently.
    // `author`, when supplied, replaces "authored by the canonical head" with
    // "authored by THIS address", the read-path half of publisher-scoped archive
    // batches. The ANCHOR handler always supplies it when the batch has a canonical
    // head, so the chunk set a head reassembles - and the occupancy set the
    // duplicate guard reads - belong to that head's own
    // publisher, not to whoever happened to broadcast the earliest row for the seq.
    // Omitted / null binds the set to the canonical head's author; the ANCHOR handler
    // omits it only when the batch has no canonical head, which leaves the set empty.
    async getAnchorChunks(batchSeq, author, totalChunks, ignoreMismatchedTotal){
        const seq = Number(batchSeq);
        // A non-finite number is serialized as a bare SQL identifier and throws inside the
        // block transaction. It cannot name a stored BIGINT row, so answer with no chunks.
        if(!Number.isFinite(seq))
            return dedupeArchiveChunks([], totalChunks, ignoreMismatchedTotal);
        let rows = (author !== undefined && author !== null)
            ? await this.doQuery(ARCHIVE_CHUNK_SET_BY_AUTHOR_SQL, [seq, String(author)])
            : await this.doQuery(ARCHIVE_CHUNK_SET_SQL,
                [seq, foldArchiveHeadFloor(this.config['NETWORK'], 'DOGE'), seq]);
        return dedupeArchiveChunks(rows, totalChunks, ignoreMismatchedTotal);
    },

    // CONTENT-ADDRESSED archive-head lookup: the archive-anchor head for one batch
    // identified by WHAT IT CONTAINS (checkpoint identity + batch_crc32 + match_count)
    // rather than by the match_batch_seq it happened to be published under.
    //
    // getAnchorV1ByBatchSeq above cannot serve this question at all. Its key is
    // match_batch_seq, and the caller that needs this read (the hub's archive publish
    // path, recovering from a crash between "head broadcast" and "batch recorded") has
    // by definition lost that seq: the re-election allocates a fresh one. The content
    // key is the only identity that survives the restart, and the publisher signs it
    // into the v1 canonical, so both sides can compute it.
    //
    // `author` scopes the answer to one publishing address. Supplied, the question
    // becomes "did THIS publisher already publish this batch", which is the only form
    // safe to act on: unscoped, a copy of an already-mined head broadcast by anyone
    // answers yes for a batch whose chunks that party never sent.
    //
    // Returns the head row (with `source` = author address and `txid`) plus the chunk
    // rows already on-chain for it, so a partially published batch is resumable:
    // { head, chunks } with head null when nothing matches (chunks then empty).
    // Status is NOT filtered here for the reason ARCHIVE_CHUNK_SET_SQL is not
    // status-filtered either: a mirrored and an unmirrored node store the same head
    // under different statuses, and the caller applies its own verdict.
    //
    // anchor_actions.chain and .network are utf8mb3, so a key holding a supplementary-plane
    // character names no stored row and is answered absent without the bind that would
    // throw errno 1267. The author is compared in memory below, never bound here.
    async getArchiveAnchorByContent(chain, network, block_index, checkpoint_seq, batch_crc32, match_count, author){
        if(!fitsUtf8mb3(chain) || !fitsUtf8mb3(network))
            return { head: null, chunks: [] };
        let rows = await this.doQuery(ARCHIVE_ANCHOR_BY_CONTENT_SQL,
            [chain, network, Number(block_index), Number(checkpoint_seq),
             String(batch_crc32).toLowerCase(), Number(match_count)]);
        let head = selectArchiveHeadRow(rows, { author: (author != null && author !== '') ? author : null });
        if(!head) return { head: null, chunks: [] };
        // Chunks are read under the head's OWN seq and author, never the caller's:
        // that pairing is what lets a resuming publisher address slots allocated by a
        // process that is gone. A head with an unresolvable author has no chunk set
        // that can be attributed, so report none rather than the whole seq's rows.
        let chunks = head.source != null
            ? await this.getAnchorChunks(
                Number(head.match_batch_seq), String(head.source), Number(head.total_chunks),
                archiveOrphanGeometryActive(this.config, head.block_index_doge))
            : [];
        return { head, chunks };
    },

    async getArchiveAnchorByRoot(chain, network, block_index, checkpoint_seq, rowRoot, rowCount, author){
        if(!fitsUtf8mb3(chain) || !fitsUtf8mb3(network)) return { head: null, chunks: [] };
        const rows = await this.doQuery(ARCHIVE_ANCHOR_BY_ROOT_SQL,
            [chain, network, Number(block_index), Number(checkpoint_seq),
             String(rowRoot), Number(rowCount)]);
        const head = selectArchiveHeadRow(rows, {
            author: author != null && author !== '' ? author : null
        });
        return { head, chunks: [] };
    },

    // Return the highest archive batch sequence this publisher has spent, at any status.
    // Chunk parent resolution (getAnchorV1ByBatchSeq) picks the author's earliest head
    // for a seq whatever its status, so a seq held only by an invalid head is still taken.
    // index_addresses.address is utf8mb3, so an author holding a supplementary-plane character
    // has spent no sequence and is answered null without the bind that would throw errno 1267.
    async getMaxArchiveBatchSeqByAuthor(author){
        if(!fitsUtf8mb3(author))
            return null;
        let network = this.config && this.config['NETWORK'];
        let headPredicate = archiveHeadPickPredicate('a')
            .replace('?', String(foldArchiveHeadFloor(network, 'DOGE')));
        let rows = await this.doQuery(
            `SELECT MAX(a.match_batch_seq) AS max_batch_seq
             FROM anchor_actions a
             JOIN actions act       ON act.action_index = a.action_index
             JOIN index_addresses adr ON adr.id = act.source_id
             WHERE ${headPredicate}
               AND adr.address = ?`,
            [String(author)]);
        let row = rows.length > 0 ? rows[0] : {};
        return row.max_batch_seq != null ? Number(row.max_batch_seq) : null;
    },

    // Archive heads at one match_batch_seq authored by one address, modeled on
    // getMaxArchiveBatchSeqByAuthor's author joins, keyed by seq instead of aggregated to a max.
    // Feed both archive re-issue guards through archiveReissueRefusal: Anchor.parseFold's v3
    // checkFoldArchiveReissue and parseArchiveHead's v1 checkHeadArchiveReissue.
    // Gate the v1 path with ARCHIVE_V1_REISSUE_REFUSAL_ACTIVATION.
    // Treat a row-set change (version, status or author filter) as moving both fold and v1
    // head verdicts, requiring a flag day that covers both paths.
    async getArchiveHeadsByAuthorAndSeq(author, batchSeq){
        const seq = Number(batchSeq);
        // A non-finite number is serialized as a bare SQL identifier and throws inside the
        // block transaction. It cannot name a stored BIGINT row, so answer absent instead.
        if(!Number.isFinite(seq)) return [];
        let rows = await this.doQuery(
            `SELECT a.batch_crc32, a.match_count, a.row_root, a.row_count, s.status
             FROM anchor_actions a
             JOIN index_statuses s  ON s.id = a.status_id
             JOIN actions act       ON act.action_index = a.action_index
             JOIN index_addresses adr ON adr.id = act.source_id
             WHERE a.match_batch_seq = ? AND a.version <> 2
               AND s.status IN ('valid', 'unverified')
               AND adr.address = ?`,
            [seq, String(author)]);
        return Array.isArray(rows) ? rows : [];
    },

};
