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
 * ANCHOR v1, the archive head: the checkpoint wrapper carrying the match
 * archive segment plus the publisher-attestation tail. Reached through
 * Anchor.parseCheckpoint in index.js; the shape checks live in validate.js,
 * the root quorum in quorum.js and the chunked-batch CRC gate in reassembly.js.
 *
 ********************************************************************/

const diag       = require('../diagnostic_events.js');
const validate   = require('../validate.js');
const { bodyDigestGateReason, bodyDigestMatches } = require('./body_digest.js');
const quorum     = require('../quorum.js');
const reassembly = require('../reassembly.js');
const gateRegistry = require('../../../consensus/gate_registry');
const { archiveReissueRefusal } = require('./archive_reissue_guard.js');

const { getLogger } = require('../../../observability/index.js');
const { logField } = require('../../../util/log_field.js');

const CHECKPOINT_SEQ_BIND_GATE =
    'anchor_checkpoint_seq_bind_activation.ANCHOR_CHECKPOINT_SEQ_BIND_ACTIVATION';
const V1_REISSUE_REFUSAL_GATE =
    'archive_v1_reissue_refusal_activation.ARCHIVE_V1_REISSUE_REFUSAL_ACTIVATION';

async function checkReplayGuards(handler, data, error, validOnly){
    // Regtest chains can be reset below rows already archived on DOGE. Unverified
    // rows from the abandoned chain must not become permanent replay watermarks.
    let replayValidOnly = validOnly || data['NETWORK'] === 'regtest';
    // Replay guards: never accept a seq BELOW the recorded max. Equal is allowed: a v0
    // and its v1 share the same checkpoint_seq by design (same wrapper), and an exact
    // replay is signature-bound to identical content, so it can only produce a harmless
    // duplicate row.
    if(!error){
        let maxSeq = await handler.indexerDb.getMaxAnchorCheckpointSeq(
            data['CHAIN'], data['NETWORK'], replayValidOnly);
        if(maxSeq !== null && Number(data['CHECKPOINT_SEQ']) < maxSeq)
            error = 'invalid: CHECKPOINT_SEQ (stale; replay of an older checkpoint)';
    }
    // The archive half of the guard needs a second condition: MATCH_BATCH_SEQ is a dense
    // counter the hub allocates from its own tables (StateAnchorPublisher.getNextBatchSeq:
    // MAX(batch_seq)+1 over every batch_seq table the hub's getNextAnchorBatchSeq lists),
    // and those tables are reset by a wipe-and-replay rebase while this watermark (read
    // from replayed anchor_actions) returns to the pre-rebase maximum. Seq alone cannot
    // tell "the hub's counter restarted" from "someone is replaying an old archive", and
    // reading it alone fails closed: every post-rebase archive indexes invalid, the
    // invalid row does not advance the watermark, and the rail stays down for as many
    // batches as history had, while paying real DOGE for each attempt.
    //
    // The wrapper checkpoint seq settles it: CHECKPOINT_SEQ is NOT dense, it equals
    // snapshot_block, a chain value that keeps advancing across any wipe. A genuine
    // replay is signature-bound to its original canonical and so carries the OLD
    // checkpoint seq; a post-rebase archive carries a strictly higher one. So a low
    // batch seq is stale only when the checkpoint is ALSO behind the newest archive's.
    //
    // Deliberately "behind", not "not ahead": two archives can legitimately ride ONE
    // checkpoint (a second batch draining leftover rows in the same cadence), and the
    // equal case is already tolerated elsewhere in this guard since an exact re-broadcast
    // is signature-bound to identical content and can only produce a duplicate row, which
    // the archive-head pick is already required to handle deterministically.
    //
    // So this guard alone does not stop a v1 head that reuses a seq its author already
    // spent on different content: below ARCHIVE_V1_REISSUE_REFUSAL_ACTIVATION such a head
    // indexes valid and only the hub's own seq floor keeps it from doing so. From that gate
    // checkHeadArchiveReissue refuses it, as checkFoldArchiveReissue does for v3 folds.
    if(!error){
        let wrapperRows = await handler.actions.protocolChanges.isEnabled(
            'ARCHIVE_REPLAY_WRAPPER_WATERMARK', Number(data['BLOCK_INDEX']));
        let wm = await handler.indexerDb.getArchiveReplayWatermarks(wrapperRows, replayValidOnly);
        let batchStale      = (wm.batchSeq !== null && Number(data['MATCH_BATCH_SEQ']) < wm.batchSeq);
        let checkpointStale = (wm.checkpointSeq !== null && Number(data['CHECKPOINT_SEQ']) < wm.checkpointSeq);
        if(batchStale && checkpointStale)
            error = 'invalid: MATCH_BATCH_SEQ (stale; replay of an older archive batch)';
    }
    return error;
}

async function checkFoldArchiveReissue(handler, data, archive, error){
    if(error || archive === null) return error;
    let active = gateRegistry.activeAt('anchor_fold_activation.ANCHOR_FOLD_ACTIVATION',
        handler.config['NETWORK'], handler.config['COIN'], Number(data['BLOCK_INDEX']), null);
    if(!active || typeof handler.indexerDb.getArchiveHeadsByAuthorAndSeq !== 'function')
        return error;
    let sourceAuthor = gateRegistry.activeAt(
        'anchor_fold_reissue_source_author_activation.ANCHOR_FOLD_REISSUE_SOURCE_AUTHOR_ACTIVATION',
        handler.config['NETWORK'], handler.config['COIN'], Number(data['BLOCK_INDEX']), null);
    return await archiveReissueRefusal(handler.indexerDb, {
        author: sourceAuthor ? data['SOURCE'] : data['PUBLISHER'],
        batchSeq: Number(archive['MATCH_BATCH_SEQ']),
        batchCrc32: archive['BATCH_CRC32'],
        matchCount: Number(archive['MATCH_COUNT']),
        rowRoot: archive['ROW_ROOT'],
        rowCount: archive['ROW_COUNT'] == null ? undefined : Number(archive['ROW_COUNT'])
    });
}

// From the v1 re-issue gate, a v1 head whose author already holds an archive under its
// MATCH_BATCH_SEQ with a different BATCH_CRC32 or MATCH_COUNT takes the retry reason, the
// refusal a v3 fold already carries. The author is the transaction source, the address
// getArchiveHeadsByAuthorAndSeq joins on. An exact re-broadcast (same CRC and count) is a
// duplicate and stays valid. Below the gate the verdict is unchanged and nothing is read.
async function checkHeadArchiveReissue(handler, data, error){
    if(error) return error;
    let active = gateRegistry.activeAt(V1_REISSUE_REFUSAL_GATE,
        handler.config['NETWORK'], handler.config['COIN'], Number(data['BLOCK_INDEX']), null);
    if(!active || typeof handler.indexerDb.getArchiveHeadsByAuthorAndSeq !== 'function')
        return error;
    return await archiveReissueRefusal(handler.indexerDb, {
        author: String(data['SOURCE'] || ''),
        batchSeq: Number(data['MATCH_BATCH_SEQ']),
        batchCrc32: data['BATCH_CRC32'],
        matchCount: Number(data['MATCH_COUNT'])
    });
}

// Persist the head: signatures, the raw publisher tail and the verdict, then the
// log line, the failure event and the anchor_actions row.
async function recordHead(handler, data, sigs, publisherSigs, error, format){
    data['VALIDATOR_SIGNATURES'] = JSON.stringify(sigs);
    // Persist the RAW wire publisher signature list, hex-shape-checked only at parse
    // time. This is UNVERIFIED transport: the DOGE handler does not evaluate the
    // publisher quorum, and consumers such as anchor_reward_derive.js must re-verify
    // it from anchor_reward_attestations before using it.
    // NULL on a degraded ATTEST_SIG_COUNT 0 tail, which carries no signatures at all.
    data['PUBLISHER_ATTESTATIONS'] = (publisherSigs.length > 0) ? JSON.stringify(publisherSigs) : null;
    if(!data['STATUS']) data['STATUS'] = (error) ? error : 'valid';

    getLogger().info("\t ANCHOR v" + logField(format) + " : " + logField(data['CHAIN']) + '/' + logField(data['NETWORK']) +
                ' @ ' + logField(data['BLOCK_INDEX_CHECKPOINTED']) + ' seq ' + logField(data['CHECKPOINT_SEQ']) +
                ' batch ' + logField(data['MATCH_BATCH_SEQ']) + ' (' + logField(data['MATCH_COUNT']) + ' matches, ' + logField(data['TOTAL_CHUNKS']) + ' chunk(s))' +
                ' : ' + logField(data['STATUS']));

    // A refused archive head prints through the same console.log as an
    // accepted one, at the same level, one word apart. The event separates
    // them for anything reading the stream.
    if(diag.isAnchorFailureStatus(data['STATUS']))
        diag.noteAnchorFailed({
            chain:          data['CHAIN'],
            reason:         data['STATUS'],
            network:        data['NETWORK'],
            version:        format,
            checkpoint_seq: data['CHECKPOINT_SEQ'],
            block_index:    data['BLOCK_INDEX']
        });

    await handler.indexerDb.createAnchorAction(data);
}

// ANCHOR v1: the archive head (a checkpoint wrapper carrying the match archive plus
// the publisher-attestation tail).
async function parseArchiveHead(handler, params, data, error, format){
    let sigBase = validate.readHeadFields(params, data);

    // Structural validation
    error = validate.validateHeadShape(handler.config, data, error);
    if(!error) error = bodyDigestGateReason(data, data.NETWORK, data.SNAPSHOT_BLOCK);
    let checkpointSeqBind = gateRegistry.activeAt(CHECKPOINT_SEQ_BIND_GATE,
        handler.config['NETWORK'], handler.config['COIN'], Number(data['BLOCK_INDEX']), null);
    if(checkpointSeqBind){
        let reason = validate.checkpointSeqBindReason(data);
        if(!error && reason) error = 'invalid: ' + reason;
    }
    // Parse the signature list, then the publisher tail it locates
    let root = validate.parseHeadSigs(params, sigBase, error);
    let sigs = root.sigs;
    error = root.error;
    let tail = validate.parseHeadPublisherTail(params, data, sigBase, root.sigCount, error, format);
    let publisherSigs = tail.publisherSigs;
    error = tail.error;

    error = await checkReplayGuards(handler, data, error, checkpointSeqBind);

    // v1 archive integrity (single-chunk batches verify inline; chunked batches verify
    // at reassembly when the last v2 arrives)
    if(!error && Number(data['TOTAL_CHUNKS']) === 1){
        let crc = handler.archiveCrc(data['ARCHIVE_B64']);
        if(crc === null)                          error = 'invalid: ARCHIVE_B64 (not gzip)';
        else if(crc !== data['BATCH_CRC32'])      error = 'invalid: BATCH_CRC32 (archive mismatch)';
        else if(!bodyDigestMatches(data.ARCHIVE_B64, data.BODY_SHA256))
            error = 'invalid: BODY_SHA256 (archive mismatch)';
        else if(gateRegistry.activeAt('archive_match_count_activation.ARCHIVE_MATCH_COUNT_ACTIVATION',
                handler.config['NETWORK'], handler.config['COIN'],
                Number(data['BLOCK_INDEX']), null) &&
                handler.archiveMatchCount(data['ARCHIVE_B64']) !== Number(data['MATCH_COUNT']))
            error = 'invalid: MATCH_COUNT (archive mismatch)';
    }
    error = await checkHeadArchiveReissue(handler, data, error);

    let q = await quorum.verifyHeadQuorum(handler, data, sigs, error);
    error = q.error;

    await recordHead(handler, data, sigs, publisherSigs, error, format);
    await reassembly.reassembleAtHead(handler, data, error, format);

    await handler.mapper.createMappings(data);
}

module.exports = { parseArchiveHead, checkFoldArchiveReissue };
