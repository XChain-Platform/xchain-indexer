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
 * ANCHOR archive reassembly: the completeness + CRC gate that binds a chunked
 * archive batch to its head's signed BATCH_CRC32, run from whichever side
 * lands last (the head in archive_head.js, the completing chunk in
 * archive_chunk.js). Both sides share the index-coverage rule
 * (aaq.archiveChunkCoverage) so the verdict never depends on arrival order.
 *
 ********************************************************************/

const gateRegistry = require('../../consensus/gate_registry');
const { bodyDigestMatches } = require('./archive/body_digest.js');
const aaq  = require('./anchor_action_query.js');
const archiveQuery = require('./anchor_action_query/archive_query.js');
const orphanGeometryActive = archiveQuery.archiveOrphanGeometryActive;
const { reportArchiveFailure } = require('./archive/archive_verdict.js');

const FOLD_GATE = 'anchor_fold_activation.ANCHOR_FOLD_ACTIVATION';
const VERDICT_GATE = 'archive_section_verdict_activation.ARCHIVE_SECTION_VERDICT_STATE_HASH_ACTIVATION';
const CHUNK_PARENT_STATUS_GATE = 'reassemble_chunk_parent_status_activation.REASSEMBLE_CHUNK_PARENT_STATUS_ACTIVATION';

function archiveFailureIsSectionScoped(handler, version, height, coin){
    return Number(version) === 3 &&
        gateRegistry.activeAt(
            VERDICT_GATE, handler.config['NETWORK'], coin, Number(height), null) &&
        gateRegistry.activeAt(
            FOLD_GATE, handler.config['NETWORK'], coin, Number(height), null);
}

// Head-side archive reassembly gate: the chunk-side gate in parseContinuation only
// fires when the parent archive head already exists, so when the completing
// continuation chunk is broadcast BEFORE its head every stored chunk is 'orphan' and
// the reassembly CRC is never checked. Re-run the completeness + CRC check here when
// the head lands last, applying the SAME status handling and index-coverage rule as
// the chunk-side path (via aaq.archiveChunkCoverage) so results stay deterministic
// across nodes.
//
// The head's own status may be 'valid' or 'unverified': a node with no mirrored
// oracle_publish snapshot stores every archive
// head 'unverified', yet the head still carries the same signed BATCH_CRC32 and the
// chunk-side path verifies regardless of the parent head's status, so 'valid' alone
// leaves the ordering nondeterminism open on exactly those nodes.
//
// A MIRRORED node holding the snapshot may instead have the quorum branch in
// quorum.js set an error, in which case reassembly does not run and no stamp lands.
// A snapshot-less node's same head is 'unverified' with error null and does run.
// The unconditional anchor_invalid state-hash class projects invalid_archive, so
// both arrival paths must apply the same valid-or-unverified admission rule.
async function reassembleAtHead(handler, data, error, format){
    if(data['ROW_ROOT'] != null) return;
    if(!error &&
       (data['STATUS'] === 'valid' || data['STATUS'] === 'unverified') &&
       Number(data['TOTAL_CHUNKS']) > 1){
        // The head reassembles its OWN publisher's chunks: archiveAuthorScope scopes the
        // set to the head's source at every height whenever the batch has a canonical head.
        let scope = await handler.archiveAuthorScope(data['MATCH_BATCH_SEQ'], data['SOURCE']);
        let ignoreMismatchedTotal = orphanGeometryActive(
            handler.config, data['BLOCK_INDEX']);
        let chunks = await handler.indexerDb.getAnchorChunks(
            Number(data['MATCH_BATCH_SEQ']), scope, Number(data['TOTAL_CHUNKS']),
            ignoreMismatchedTotal);
        let ordered = aaq.archiveChunkCoverage(
            chunks, Number(data['TOTAL_CHUNKS']), ignoreMismatchedTotal);
        if(ordered){
            let b64 = String(data['ARCHIVE_B64'] || '');
            for(let c of ordered) b64 += c.archive_b64;
            let crc = handler.archiveCrc(b64);
            const digestMismatch = !bodyDigestMatches(b64, data['BODY_SHA256']);
            if(crc === null || crc !== String(data['BATCH_CRC32']) || digestMismatch){
                let sectionScoped = archiveFailureIsSectionScoped(
                    handler, format, data['BLOCK_INDEX'], handler.config['COIN']);
                await reportArchiveFailure(handler, {
                    logLine: "\t ANCHOR v" + format + " : batch " + data['MATCH_BATCH_SEQ'] + ' head-side reassembly ' + (digestMismatch ? 'BODY_SHA256' : 'CRC') + ' mismatch, flagging invalid_archive',
                    event: {
                        chain:           data['CHAIN'],
                        reason:          'invalid_archive: head-side reassembly ' + (digestMismatch ? 'BODY_SHA256' : 'CRC') + ' mismatch',
                        network:         data['NETWORK'],
                        version:         format,
                        match_batch_seq: data['MATCH_BATCH_SEQ'],
                        block_index:     data['BLOCK_INDEX']
                    },
                    actionIndex: Number(data['ACTION_INDEX'])
                }, sectionScoped);
            } else if(gateRegistry.activeAt(
                      'archive_match_count_activation.ARCHIVE_MATCH_COUNT_ACTIVATION',
                      handler.config['NETWORK'], handler.config['COIN'],
                      Number(data['BLOCK_INDEX']), null) &&
                      handler.archiveMatchCount(b64) !== Number(data['MATCH_COUNT'])){
                let sectionScoped = archiveFailureIsSectionScoped(
                    handler, format, data['BLOCK_INDEX'], handler.config['COIN']);
                await reportArchiveFailure(handler, {
                    logLine: "\t ANCHOR v" + format + " : batch " + data['MATCH_BATCH_SEQ'] + ' head-side reassembly MATCH_COUNT mismatch, flagging invalid_archive',
                    event: {
                        chain:           data['CHAIN'],
                        reason:          'invalid_archive: head-side reassembly MATCH_COUNT mismatch',
                        network:         data['NETWORK'],
                        version:         format,
                        match_batch_seq: data['MATCH_BATCH_SEQ'],
                        block_index:     data['BLOCK_INDEX']
                    },
                    actionIndex: Number(data['ACTION_INDEX'])
                }, sectionScoped);
            }
        }
    }
}

async function chunkParentStatusAdmitted(handler, data, parent, gateActive){
    if(!gateActive) return true;

    let status = await handler.indexerDb.getStatusString(parent.status_id);
    if(status === 'valid') return true;
    return status === 'unverified';
}

// When the last chunk lands, verify the reassembled archive against the
// parent v1's signed CRC and flag the parent if the blob doesn't bind. The
// completing chunk must be usable first. Once CHUNK_PARENT_STATUS_GATE is active,
// the parent must also have the valid or unverified status the head-side
// path admits. Completeness is decided by index coverage, never by a bare chunk
// count, so a stray out-of-range orphan can neither pad an incomplete set to
// length nor block a complete one.
async function reassembleAtChunk(handler, data, parent, scope, error){
    if(parent && parent.row_root != null) return;
    let journal = gateRegistry.activeAt(
        CHUNK_PARENT_STATUS_GATE, handler.config['NETWORK'], null,
        Number(data['BLOCK_INDEX']), null);
    if(!error && parent && (data['STATUS'] === 'valid' || data['STATUS'] === 'unverified') &&
       await chunkParentStatusAdmitted(handler, data, parent, journal)){
        let ignoreMismatchedTotal = archiveOrphanGeometryActive(handler, parent);
        let chunks = await handler.indexerDb.getAnchorChunks(
            Number(data['MATCH_BATCH_SEQ']), scope, Number(parent.total_chunks),
            ignoreMismatchedTotal);
        let ordered = aaq.archiveChunkCoverage(
            chunks, Number(parent.total_chunks), ignoreMismatchedTotal);
        if(ordered){
            let b64 = String(parent.archive_b64 || '');
            for(let c of ordered) b64 += c.archive_b64;
            let crc = handler.archiveCrc(b64);
            const digestMismatch = !bodyDigestMatches(b64, parent.body_sha256);
            if(crc === null || crc !== String(parent.batch_crc32) || digestMismatch){
                let sectionScoped = archiveFailureIsSectionScoped(
                    handler, parent.version, parent.block_index_doge, 'DOGE');
                await reportArchiveFailure(handler, {
                    logLine: "\t ANCHOR v2 : batch " + data['MATCH_BATCH_SEQ'] + ' reassembly ' + (digestMismatch ? 'BODY_SHA256' : 'CRC') + ' mismatch, flagging invalid_archive',
                    event: {
                        chain:           parent.chain,
                        reason:          'invalid_archive: reassembly ' + (digestMismatch ? 'BODY_SHA256' : 'CRC') + ' mismatch',
                        network:         handler.config['NETWORK'],
                        version:         2,
                        match_batch_seq: data['MATCH_BATCH_SEQ'],
                        block_index:     data['BLOCK_INDEX']
                    },
                    actionIndex: Number(parent.action_index)
                }, sectionScoped, journal);
            } else if(parent.match_count != null &&
                      gateRegistry.activeAt(
                          'archive_match_count_activation.ARCHIVE_MATCH_COUNT_ACTIVATION',
                          handler.config['NETWORK'], 'DOGE',
                          Number(parent.block_index_doge), null) &&
                      handler.archiveMatchCount(b64) !== Number(parent.match_count)){
                let sectionScoped = archiveFailureIsSectionScoped(
                    handler, parent.version, parent.block_index_doge, 'DOGE');
                await reportArchiveFailure(handler, {
                    logLine: "\t ANCHOR v2 : batch " + data['MATCH_BATCH_SEQ'] + ' reassembly MATCH_COUNT mismatch, flagging invalid_archive',
                    event: {
                        chain:           parent.chain,
                        reason:          'invalid_archive: reassembly MATCH_COUNT mismatch',
                        network:         handler.config['NETWORK'],
                        version:         2,
                        match_batch_seq: data['MATCH_BATCH_SEQ'],
                        block_index:     data['BLOCK_INDEX']
                    },
                    actionIndex: Number(parent.action_index)
                }, sectionScoped, journal);
            }
        }
    }
}

function archiveOrphanGeometryActive(handler, parent){
    return orphanGeometryActive(handler.config, parent && parent.block_index_doge);
}

module.exports = { reassembleAtHead, reassembleAtChunk, archiveOrphanGeometryActive };
