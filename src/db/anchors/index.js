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
 * XChain Indexer - Database mixin: anchors
 * 
 * The queries over the anchors table family in src/sql/. Installed onto Database.prototype by
 * db/index.js, so call sites stay this.db.<method>().
 *
 ********************************************************************/

// Load required libraries
const mariadb = require('mariadb');
const path    = require('path');
const { buildStateHashData, ARCHIVE_HEAD_VERSIONS, ARCHIVE_HEAD_VERSIONS_SQL,
        archiveHeadPredicate } = require('../../consensus/state_hash');
const { CHECKPOINT_VERSIONS: ANCHOR_CHECKPOINT_VERSIONS,
        ARCHIVE_CHUNK_SET_SQL, ARCHIVE_CHUNK_SET_BY_AUTHOR_SQL,
        ARCHIVE_ANCHOR_BY_CONTENT_SQL, selectArchiveHeadRow,
        dedupeArchiveChunks } = require('../../actions/anchor/anchor_action_query');
// The validator_rewards ledger-key qualifier rule, shared with the two JS writers so the
// SQL predicate here and they cannot disagree about which reward type is qualified.
const arKey = require('../../actions/anchor/anchor_reward_key.js');
// The column coercion that lets even a rejected ANCHOR wire store its row lives beside
// this mixin in anchors/, so createAnchorAction reads as the upsert it is.
const { anchorActionRow, anchorMarkerValues } = require('./anchor_action_row.js');
const { archiveHeadPickPredicate, foldArchiveHeadFloor } = require('./archive_head_pick.js');
const { writeArchiveStatus } = require('./archive_status_journal.js');
const { markerSectionsArmed, withMarkerSections } = require('./marker_sections.js');
const gateRegistry = require('../../consensus/gate_registry.js');

const CHECKPOINT_SEQ_BIND_GATE =
    'anchor_checkpoint_seq_bind_activation.ANCHOR_CHECKPOINT_SEQ_BIND_ACTIVATION';

function checkpointSeqBindValidOnly(db, requested){
    if(requested !== undefined) return requested === true;
    return gateRegistry.activeAt(CHECKPOINT_SEQ_BIND_GATE,
        db.config['NETWORK'], db.config['COIN'], Number(db.blockIndex), null);
}

module.exports = {

    // Option C (derive-on-BTC-side): mirrored anchor_reward_attestations rows whose
    // reward has NOT yet been derived into validator_rewards, matured to `maxSnapshotBlock`.
    //
    // `maxSnapshotBlock` is the MATURITY WATERMARK the caller computed, i.e. the current BTC
    // block MINUS ANCHOR_REWARD_MIRROR_MATURITY, not the current block itself. Keying on the
    // current block matured a row the instant its snapshot_block was reached, but
    // snapshot_block is a height already in the PAST when the row is written (the hub writes
    // only after the DOGE anchor buries, after the publisher failover ladder, and after the
    // hub-to-hub federation hop), so two nodes whose mirrors differed by one row derived the
    // same reward at different heights and forked the ledger hash. See
    // anchor_reward_activation.ANCHOR_REWARD_MIRROR_MATURITY for the watermark and
    // HubDbSync.waitForAnchorAttestationSync for the completeness half of the rule.
    // Returned flat, ordered by (reward_type, round_reference, publisher) so the
    // caller can group each logical reward and reconcile the smallest-pubkey winner across a
    // failover double-publish. NOT-EXISTS-scoped so a group already derived is skipped and a
    // reorg that block-scoped-deletes the reward at snapshot_block re-exposes it for replay.
    //
    // The exclusion is PUBLISHER-scoped, not round-scoped. A round-scoped
    // `NOT EXISTS (... reward_type + round_reference)` drops the WHOLE round the moment any
    // publisher is derived, so a failover publisher whose attestation mirrors in AFTER that
    // first derive is never inserted and reconcileAnchorRewardWinner never compares it. The
    // smallest-pubkey winner rule is then order-dependent: a node (or a from-genesis replay)
    // that saw both publishers in one fetch keeps MIN(pubkey), while a node that saw the
    // smaller one late keeps the larger - divergent COLLECT credit with no self-healing path,
    // since this is the only surviving materialization path at/above the derive flag-day.
    // Comparing against the already-derived pubkey restores order-independence: an attestation
    // that would LOSE to (sorts >= ) a derived winner stays excluded, so a settled round never
    // re-derives, while one that would WIN is re-admitted, inserted, and collapses the round to
    // the true minimum. Self-terminating - after the promotion the new winner excludes both.
    // Compared under the shared utf8_general_ci collation, the same one MIN(pk.pubkey) in
    // reconcileAnchorRewardWinner elects, so the two predicates cannot disagree. Driven
    // against a real MariaDB in test/integration/anchor_reward_late_publisher.test.js: the
    // unit tier stubs doQuery, and doQuery swallows a non-transactional query error, so a
    // shape-only test cannot tell this predicate from one that derives nothing at all.
    async getPendingAnchorRewardAttestations(network, maxSnapshotBlock){
        return await this.doQuery(
            'SELECT ara.chain, ara.network, ara.reward_type, ara.round_reference, ara.snapshot_block, ' +
            '       ara.publisher, ara.publisher_attestations, ara.doge_anchor_txid ' +
            '  FROM anchor_reward_attestations ara ' +
            ' WHERE ara.network = ? AND ara.snapshot_block <= ? ' +
            // The exclusion is also QUALIFIER-scoped. Matching on (reward_type,
            // round_reference) alone made this the FIRST place the archive collapse bit:
            // 'anchor_archive' round_reference is MATCH_BATCH_SEQ, a dense hub counter a
            // wipe-and-replay rebase reissues, so once ONE archive anchor was derived, a
            // genuinely distinct later archive anchor that happened to reuse that seq matched
            // this NOT EXISTS and was never returned as pending at all - suppressed before
            // reconcile ever saw it, so no amount of reconcile-side fixing could recover it.
            // Comparing the qualifier a derived row WOULD carry (snapshot_block for the
            // archive leg, 0 otherwise - the SQL twin of anchor_reward_key.rewardRoundQualifier,
            // emitted from that module so the two forms cannot drift) makes the exclusion
            // speak about the same logical reward the ledger key does.
            '   AND NOT EXISTS (SELECT 1 FROM validator_rewards vr ' +
            '                     JOIN index_pubkeys pk ON pk.id = vr.signing_pubkey_id ' +
            '                    WHERE vr.reward_type = ara.reward_type ' +
            '                      AND vr.round_reference = ara.round_reference ' +
            '                      AND vr.round_qualifier = ' + arKey.sqlRoundQualifier('ara.reward_type', 'ara.snapshot_block') + ' ' +
            '                      AND pk.pubkey <= LOWER(ara.publisher)) ' +
            // With network fixed above, these columns are the complete uq_reward_tuple.
            // Every ordering term is mirrored consensus content rather than a local row id.
            ' ORDER BY ara.reward_type, ara.round_reference, ara.publisher, ara.snapshot_block, ara.chain',
            [network, maxSnapshotBlock]);
    },

    // The same pending tuples as getPendingAnchorRewardAttestations, with every distinct copy
    // of each: the kept row, then each anchor_reward_attestation_copies row of a tuple the main
    // table holds. Read from ANCHOR_REWARD_COPY_SELECTION_ACTIVATION by the copy selector
    // (consensus/anchor_reward_derive/copy_selection.js), which dedupes the kept row against
    // its own recorded copy by digest. Ordered by mirrored content only, never a local id.
    async getPendingAnchorRewardAttestationCopies(network, maxSnapshotBlock){
        const pending =
            '   AND NOT EXISTS (SELECT 1 FROM validator_rewards vr ' +
            '                     JOIN index_pubkeys pk ON pk.id = vr.signing_pubkey_id ' +
            '                    WHERE vr.reward_type = ara.reward_type ' +
            '                      AND vr.round_reference = ara.round_reference ' +
            '                      AND vr.round_qualifier = ' + arKey.sqlRoundQualifier('ara.reward_type', 'ara.snapshot_block') + ' ' +
            '                      AND pk.pubkey <= LOWER(ara.publisher)) ';
        const cols = 'ara.chain, ara.network, ara.reward_type, ara.round_reference, ara.snapshot_block, ara.publisher';
        return await this.doQuery(
            'SELECT * FROM (' +
            'SELECT ' + cols + ', ara.publisher_attestations, ara.doge_anchor_txid ' +
            '  FROM anchor_reward_attestations ara ' +
            ' WHERE ara.network = ? AND ara.snapshot_block <= ? ' + pending +
            'UNION ALL ' +
            'SELECT ' + cols + ', c.publisher_attestations, c.doge_anchor_txid ' +
            '  FROM anchor_reward_attestation_copies c ' +
            '  JOIN anchor_reward_attestations ara ON ara.chain = c.chain AND ara.network = c.network ' +
            '   AND ara.reward_type = c.reward_type AND ara.round_reference = c.round_reference ' +
            '   AND ara.snapshot_block = c.snapshot_block AND ara.publisher = c.publisher ' +
            ' WHERE ara.network = ? AND ara.snapshot_block <= ? ' + pending +
            ') copies ORDER BY reward_type, round_reference, publisher, snapshot_block, chain',
            [network, maxSnapshotBlock, network, maxSnapshotBlock]);
    },

    /*
     * ANCHOR action methods (DOGE-only on-chain state commitments).
     * anchor_actions is the permanent on-chain record (action-indexed, rolled back
     * like any data table); the hub-mirrored state_checkpoints copy is the live
     * verification source. Spec: xchain-documentation/protocol/actions/ANCHOR.md
     */

    // Create/Update record in `anchor_actions` table.
    //
    // Keyed on (action_index, section_index), not action_index alone: an ANCHOR v0 bundle
    // is ONE action carrying N per-chain sections, and each section gets its own row so
    // idx_anchor_checkpoint and every per-chain reader keep working unchanged. Every
    // version that carries a single body (the v1/v2 archive rows) writes section_index 0,
    // which is also the column's DEFAULT, so old rows and old writers land where they
    // always did.
    async createAnchorAction(data){
        data            = this.normalizeDataValues(data);
        let status_id   = await this.createStatus(data['STATUS']);
        let action_index = data['ACTION_INDEX'];

        // Every bound value is coerced to fit its column first (anchor_action_row.js says why
        // a rejected wire must still store): args follows the column order of the UPDATE SET
        // and the INSERT below, and section_index is the second half of the row key.
        let { section_index, args } = anchorActionRow(data, status_id);
        // A network that arms the supersession marker binds its pair as well, on every version
        // so a rewritten row never keeps an old pair. Unarmed, neither column is named.
        let markers = markerSectionsArmed(this.config['NETWORK']);
        if(markers) args = args.concat(anchorMarkerValues(data));
        let exists = (await this.doQuery(
            "SELECT action_index FROM anchor_actions WHERE action_index=? AND section_index=? LIMIT 1",
            [action_index, section_index])).length > 0;
        if(exists){
            await this.doQuery(
                `UPDATE anchor_actions SET section_index=?, version=?, chain=?, network=?, block_index=?, block_hash=?,
                        ledger_hash=?, actions_hash=?, contract_hash=?, checkpoint_seq=?, snapshot_block=?,
                        state_root=?, state_root_version=?, block_merkle_root=?, block_merkle_version=?,
                        match_batch_seq=?, match_count=?, row_root=?, row_count=?, batch_crc32=?, total_chunks=?, chunk_index=?,
                        archive_b64=?, validator_signatures=?, publisher=?, publisher_attestations=?,
                        status_id=?, block_index_doge=?, body_sha256=?${markers ? ', supersedes_from=?, rules_digest=?' : ''}
                 WHERE action_index=? AND section_index=?`, args.concat([action_index, section_index]));
        } else {
            await this.doQuery(
                `INSERT INTO anchor_actions
                        (section_index, version, chain, network, block_index, block_hash, ledger_hash, actions_hash,
                         contract_hash, checkpoint_seq, snapshot_block, state_root, state_root_version,
                         block_merkle_root, block_merkle_version, match_batch_seq, match_count,
                         row_root, row_count, batch_crc32, total_chunks, chunk_index, archive_b64, validator_signatures,
                         publisher, publisher_attestations,
                         status_id, block_index_doge, body_sha256${markers ? ', supersedes_from, rules_digest' : ''}, action_index)
                 VALUES (${markers ? '?, ?, ' : ''}?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, args.concat([action_index]));
        }
    },

    // Highest VALID checkpoint_seq recorded for (chain, network) - the ANCHOR
    // replay guard. Only status 'valid'/'unverified' rows count (an 'invalid: ...'
    // replay attempt must not poison the watermark).
    async getMaxAnchorCheckpointSeq(chain, network, validOnly){
        // Version set is the single source of truth in anchor_action_query.js
        // (shared with getAnchorActionByCheckpoint + the RPC) so the replay
        // watermark can never drift from the checkpoint-bearing definition
        // (a hand-copied literal here once omitted a live checkpoint version, freezing the guard).
        let versions = ANCHOR_CHECKPOINT_VERSIONS;
        let statuses = checkpointSeqBindValidOnly(this, validOnly) ? `'valid'` : `'valid', 'unverified'`;
        let query = `SELECT MAX(a.checkpoint_seq) AS max_seq
                     FROM anchor_actions a
                     JOIN index_statuses s ON s.id = a.status_id
                     WHERE a.chain = ? AND a.network = ?
                       AND ${withMarkerSections(`a.version IN (${versions.map(() => '?').join(', ')})`, network)}
                       AND s.status IN (${statuses})`;
        let rows = await this.doQuery(query, [chain, network, ...versions]);
        return (rows.length > 0 && rows[0].max_seq != null) ? Number(rows[0].max_seq) : null;
    },

    // Look up the on-chain ANCHOR checkpoint record for one checkpoint identity
    // (chain, network, block_index, checkpoint_seq), joined to its status. Only
    // checkpoint-bearing versions (0/1/3, per CHECKPOINT_VERSIONS in db/anchor_sql.js,
    // imported above as ANCHOR_CHECKPOINT_VERSIONS; a v0 row is one bundle SECTION and
    // carries its own checkpoint identity, v1 is the archive head and carries its
    // wrapper checkpoint's, a v3 folded action's chain rows are its sections, and v2 is
    // an archive continuation chunk with no checkpoint identity at all). A bundle
    // therefore answers this read per section, with no bundle-level RPC of its own.
    // Returns the highest action_index
    // match (a reorg-replayed re-anchor supersedes an earlier one) or null. Read path
    // for the getanchoraction RPC: it lets the hub confirm an announced anchor actually
    // landed on-chain, with the matching payload, at DOGE depth, before trusting an
    // anchor-gossip stamp/reward (the block_index_doge column carries the DOGE height).
    async getAnchorActionByCheckpoint(chain, network, block_index, checkpoint_seq){
        // Version set is the single source of truth in db/anchor_sql.js (re-exported
        // through anchor_action_query.js to the RPC + tests) so the SQL filter can never drift from it.
        let versions = ANCHOR_CHECKPOINT_VERSIONS;
        let query = `SELECT a.action_index, a.version, a.chain, a.network, a.block_index,
                            a.block_hash, a.ledger_hash, a.actions_hash, a.contract_hash,
                            a.checkpoint_seq, a.snapshot_block, a.state_root, a.state_root_version,
                            a.block_merkle_root, a.block_merkle_version, a.block_index_doge, s.status
                     FROM anchor_actions a
                     JOIN index_statuses s ON s.id = a.status_id
                     WHERE a.chain = ? AND a.network = ? AND a.block_index = ? AND a.checkpoint_seq = ?
                       AND ${withMarkerSections(`a.version IN (${versions.map(() => '?').join(', ')})`, network)}
                     ORDER BY a.action_index DESC
                     LIMIT 1`;
        let rows = await this.doQuery(query,
            [chain, network, Number(block_index), Number(checkpoint_seq), ...versions]);
        return rows.length > 0 ? rows[0] : null;
    },

    // The two watermarks the archive replay guard needs, read from ONE row
    // set so they cannot disagree: the highest archive batch seq recorded, and the
    // highest wrapper checkpoint seq among those same archive-head rows.
    //
    // They are returned together deliberately. The guard rejects a stale
    // batch seq only when the wrapper checkpoint is ALSO not advancing, so two
    // independently-read watermarks could describe row sets that never coexisted
    // (one stubbed, one live; one filtered on a drifted version list) and the guard
    // would then reject a legitimate archive or admit a replay. Reading both in one
    // statement makes the impossible combination unrepresentable. The row predicate
    // is shared with the state-hash fold so every folded archive head contributes,
    // ORed with the exported ARCHIVE_HEAD_VERSIONS set (never a hand-copied literal)
    // so this watermark's version coverage cannot drift from the checkpoint-bearing
    // definition, the same discipline getMaxAnchorCheckpointSeq already states.
    //
    // 'unverified' is included for the same reason it is in getMaxAnchorCheckpointSeq:
    // a node with no mirrored oracle_publish snapshot cannot verify signatures and
    // stores every well-formed ANCHOR unverified, so excluding it would make the
    // watermark differ between mirrored and unmirrored nodes. Note the direction of
    // that exposure: a poisoned row can only push either watermark UP, which makes
    // the guard stricter, never more permissive.
    //
    // `wrapperRows` (the ARCHIVE_REPLAY_WRAPPER_WATERMARK gate, read by the caller)
    // widens the row set, still ONE statement, with the wrapper chain row of each v3
    // archive: the folded action's chain row that carries the archive's total_chunks.
    // A v3 archive head row stores no checkpoint_seq, so the wrapper row is the only
    // place a v3 archive's post-fold checkpoint seq lives. It has no match_batch_seq,
    // so the batch watermark is unchanged.
    async getArchiveReplayWatermarks(wrapperRows, validOnly){
        let versions = ARCHIVE_HEAD_VERSIONS;
        let wrapper = wrapperRows
            ? ` OR (a.version = 3 AND a.chain IS NOT NULL AND a.total_chunks IS NOT NULL)` : ``;
        let statuses = checkpointSeqBindValidOnly(this, validOnly) ? `'valid'` : `'valid', 'unverified'`;
        // Every branch is parenthesised and the whole row set is grouped once, so the
        // status filter below applies to the wrapper branch exactly as to the others.
        let rowSet = `(${archiveHeadPredicate('a')}) OR (a.version IN (${versions.map(() => '?').join(', ')}))${wrapper}`;
        let query = `SELECT MAX(a.match_batch_seq) AS max_batch_seq,
                            MAX(a.checkpoint_seq)  AS max_checkpoint_seq
                     FROM anchor_actions a
                     JOIN index_statuses s ON s.id = a.status_id
                     WHERE (${rowSet})
                       AND s.status IN (${statuses})`;
        let rows = await this.doQuery(query, versions);
        let row  = rows.length > 0 ? rows[0] : {};
        return {
            batchSeq:      (row.max_batch_seq      != null) ? Number(row.max_batch_seq)      : null,
            checkpointSeq: (row.max_checkpoint_seq != null) ? Number(row.max_checkpoint_seq) : null,
        };
    },

    // The archive-head anchor that started an
    // archive batch (status irrelevant - chunk geometry checks belong to the caller).
    // match_batch_seq is NOT unique: checkReplayGuards in actions/anchor/archive/archive_head.js accepts
    // an EQUAL MATCH_BATCH_SEQ ('never below the recorded max; equal is allowed'), so a
    // permissionless re-broadcast or failover double-publish stores a SECOND head row for
    // the same batch. The returned parent feeds a consensus-visible geometry/CRC verdict in
    // actions/anchor/reassembly.js and archive/archive_verdict.js (TOTAL_CHUNKS gate + batch_crc32 reassembly, which stamp
    // setAnchorArchiveStatus(parent.action_index,'invalid_archive')), so the pick MUST be a
    // deterministic total order or two honest nodes select different parents and persist
    // divergent anchor_actions status fleet-wide. ORDER BY action_index ASC picks the EARLIEST
    // (canonical) head - the one that actually STARTED the batch - matching the 'lowest
    // action_index wins' tie-break the v2-continuation dedup below already uses. Order on
    // action_index (consensus-visible, unique on this single-network table), never the local
    // AUTO_INCREMENT id, which differs per node.
    // The row also carries `source`, the head's AUTHOR via actions.source_id, LEFT JOINed
    // so the PICK matches an author-free query (an inner join would skip an unlinked head
    // and move a consensus-visible geometry verdict). The archive chunk path takes this row
    // as a chunk's parent only when `source` equals the chunk's publisher, else re-picks with
    // that publisher as `author`, so a head with a null `source` is never a chunk's parent.
    // `author`, when supplied, narrows the candidates to heads authored by
    // that address, i.e. the batch key becomes (match_batch_seq, head author). The
    // archive chunk path passes the chunk's own publisher so a junk head broadcast at
    // another publisher's batch seq can no longer be the parent that governs that
    // publisher's chunks. Omitted / null picks the canonical head (earliest row for the
    // seq, any author), the starting row every caller resolves first. Either way a folded
    // v3 head is a candidate only at or above the fold activation floor. The narrowing
    // rides on the SAME LEFT-joined address the row already exposes as `source`: a head
    // whose author cannot be resolved compares unequal and is skipped, which is
    // fail-closed (the chunk lands 'orphan' rather than authenticated against nothing).
    async getAnchorV1ByBatchSeq(batchSeq, author){
        const seq = Number(batchSeq);
        // A non-finite number is serialized as a bare SQL identifier and throws inside the
        // block transaction. It cannot name a stored BIGINT row, so answer absent instead.
        if(!Number.isFinite(seq)) return null;
        let scoped = (author !== undefined && author !== null);
        let rows = await this.doQuery(
            `SELECT a.*, adr.address AS source
             FROM anchor_actions a
             LEFT JOIN actions         act ON act.action_index = a.action_index
             LEFT JOIN index_addresses adr ON adr.id           = act.source_id
             WHERE ${archiveHeadPickPredicate('a')} AND a.match_batch_seq = ?` +
            (scoped ? ` AND adr.address = ?` : ``) +
            ` ORDER BY a.action_index ASC LIMIT 1`,
            scoped
                ? [foldArchiveHeadFloor(this.config['NETWORK'], 'DOGE'), seq, String(author)]
                : [foldArchiveHeadFloor(this.config['NETWORK'], 'DOGE'), seq]);
        return rows.length > 0 ? rows[0] : null;
    },

    // Flag an anchor row (e.g. 'invalid_archive' when chunk reassembly fails CRC).
    //
    // Keyed on action_index ALONE, deliberately, even though the table's PK is now
    // (action_index, section_index): the anchor verdict is ALL-OR-NOTHING (spec D15), so
    // every section row of one action always carries the same status and stamping them
    // together is the correct behavior, not an oversight. Do not "fix" this into a
    // section-scoped update: an archive head is a single-body v1 row at section 0
    // anyway, and a per-section stamp would let one action hold two verdicts, which no
    // reader is built to reconcile.
    async setAnchorArchiveStatus(actionIndex, status, journal){
        let status_id = await this.createStatus(status);
        await writeArchiveStatus(this, actionIndex, status_id, false, journal);
    },

    async setAnchorArchiveRowStatus(actionIndex, status, journal){
        let status_id = await this.createStatus(status);
        await writeArchiveStatus(this, actionIndex, status_id, true, journal);
    },


    // Lowest locally parsed ANCHOR section at or above a height whose quorum THIS node
    // verified at parse time. status 'valid' only: 'unverified' means the row was stored
    // without a signature check because no capability snapshot was on hand, and that is
    // exactly the checkpoint a bridge proof must never be handed.
    // version is one section version or a list of them, bound as one placeholder each.
    async getEarliestValidAnchorCheckpoint(version, chain, network, atOrAfterBlock){
        const versions = [].concat(version);
        // Strict: a consensus-input read, where a fault returned as [] would read as "no rows".
        // End on the primary key so the pick is total: the replay guards admit an equal seq,
        // so two valid rows can tie on (block_index, checkpoint_seq), and the first-anchored one wins.
        return await this.doQueryStrict(
            `SELECT a.chain, a.network, a.block_index, a.checkpoint_seq, a.snapshot_block,
                    a.state_root, a.state_root_version, a.supersedes_from, a.rules_digest
             FROM anchor_actions a
             JOIN index_statuses s ON s.id = a.status_id
             WHERE a.version IN (${versions.map(() => '?').join(', ')}) AND a.chain = ? AND a.network = ? AND a.block_index >= ?
               AND a.state_root IS NOT NULL AND s.status = 'valid'
             ORDER BY a.block_index ASC, a.checkpoint_seq DESC, a.action_index ASC, a.section_index ASC
             LIMIT 1`,
            [...versions, chain, network, atOrAfterBlock]);
    },

    // The hub-mirrored state_checkpoints candidates at or above a height, lowest first. The
    // caller re-verifies each and keeps the first that passes, so this returns several rows
    // rather than one: a row at the lowest qualifying height may fail re-verification, and
    // the next candidate up is then the honest pick rather than a stall. Capped at 8 because
    // it runs inside the block loop. Reads the mirror home, not the indexer's own tables, and
    // strictly: a separate hub handle sits outside the block transaction, where doQuery returns [] on error.
    async getMirroredStateCheckpointCandidates(chain, network, atOrAfterBlock){
        return await this.mirrorDb().doQueryStrict(
            `SELECT * FROM state_checkpoints
             WHERE chain = ? AND network = ? AND block_index >= ? AND state_root IS NOT NULL
             ORDER BY block_index ASC, checkpoint_seq DESC
             LIMIT 8`,
            [chain, network, atOrAfterBlock]);
    },

    // Every mirrored marker that can supersede this checkpoint. Full rows let the caller
    // establish marker quorum before a marker can refuse a candidate. This is uncapped and
    // independent of state_root because a marker can sit outside the candidate page.
    async getMirroredCheckpointSuperseders(chain, network, checkpointSeq, blockIndex){
        return await this.mirrorDb().doQueryStrict(
            `SELECT * FROM state_checkpoints
             WHERE chain = ? AND network = ? AND checkpoint_seq > ?
               AND supersedes_from IS NOT NULL AND supersedes_from <= ?`,
            [chain, network, checkpointSeq, blockIndex]);
    },

    // On-chain marker set visible by this DOGE processing height.
    async getValidAnchorCheckpointSuperseders(chain, network, processingBlock){
        return await this.doQueryStrict(
            `SELECT a.chain, a.network, a.block_index, a.checkpoint_seq, a.snapshot_block,
                    a.supersedes_from, a.rules_digest
             FROM anchor_actions a
             JOIN index_statuses s ON s.id = a.status_id
             WHERE a.version = 4 AND a.chain = ? AND a.network = ?
               AND a.block_index_doge <= ? AND a.supersedes_from IS NOT NULL
               AND a.rules_digest IS NOT NULL AND s.status = 'valid'
             ORDER BY a.block_index_doge ASC, a.action_index ASC, a.section_index ASC`,
            [chain, network, processingBlock]);
    },

    // The same two reads on the BTC anchor axis, for a DOGE- or LTC-origin escrow checkpoint.
    ...require('./checkpoint_anchor_axis.js'),

};
