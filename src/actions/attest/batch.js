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
 * XChain Indexer - ATTEST handler part
 *
 * ATTEST v5/v6: the response batch head and continuation wires, and the stored-row helpers they share.
 *
 * Installed onto Attest.prototype by actions/attest/index.js, so call sites stay
 * this.<method>().
 *
 ********************************************************************/

'use strict';

// The v5/v6 wire: layout, chunking, caps and reassembly. Pure, and byte-twinned
// into xchain-hub so the publisher that BUILDS a batch and this parser cannot
// disagree about its bytes.
const abw     = require('./attest_batch_wire.js');
// Picks the row field set a batch must carry from its own signed anchor (see batch_absorb.js).
const { isAdmissionEra } = require('../../consensus/gates/mirror_admission_gate.js');
const { getLogger } = require('../../observability/index.js');
const { logField } = require('../../util/log_field.js');
const { BATCH_CHAIN } = require('./constants.js');

// Head integer fields must fit their BIGINT UNSIGNED columns on the exact Number the writer binds.
// Apply this after every other rule so only an unwritable row is refused, preserving recorded
// verdicts without an activation height.
const U64_MAX = '18446744073709551615';

function batchHeadColumnError(util, head, error){
    if(error || !head || !head.ok) return error;
    for(const [field, value] of [['WINDOW_START', head.windowStart], ['WINDOW_END', head.windowEnd],
                                 ['BTC_BLOCK_HEIGHT', head.btcBlockHeight]]){
        if(!util.storesInIntegerColumn(value, '0', U64_MAX))
            return 'invalid: ' + field + ' (format)';
    }
    return error;
}

function batchContinuationWire(config, params, error){
    if(!error && String(config['COIN']) !== BATCH_CHAIN)
        error = 'invalid: ATTEST v6 (batches ride the ' + BATCH_CHAIN + ' rail)';

    let chunk = null;
    if(!error){
        chunk = abw.parseAttestBatchContinuation(params);
        if(!chunk.ok) error = chunk.status;
    }
    return { chunk, error };
}

// Geometry must agree with the owning head so different encodings of one window cannot
// interleave into a body no publisher produced; these fields are not signed, so this is
// an encoding-consistency rule rather than signature verification.
function batchContinuationGeometryError(headRow, chunk, error){
    if(!error && headRow && Number(headRow.total_chunks) !== chunk.totalChunks)
        return 'invalid: TOTAL_CHUNKS (does not match the batch head)';
    if(!error && headRow && String(headRow.batch_crc32) !== chunk.batchCrc32)
        return 'invalid: BATCH_CRC32 (does not match the batch head)';
    return error;
}

function stampBatchContinuation(context, data, chunk, error){
    data['REQUEST_ID'] = chunk && chunk.ok ? chunk.batchKey : '';
    data['VERSION']    = abw.ATTEST_BATCH_CONTINUATION_VERSION;
    data['STATUS']     = error || 'valid';
    stampBatchColumns(data, chunk, chunk && chunk.ok ? chunk.chunkIndex : null);

    getLogger().info("\t ATTEST v6 : batch=" + logField(String(data['REQUEST_ID']).substring(0,16)) + '...' +
                (chunk && chunk.ok ? ' : chunk=' + logField(chunk.chunkIndex) + '/' + logField(chunk.totalChunks) : '') +
                ' : ' + logField(data['STATUS']));
}

// Persist each wire's slot and body slice, plus the head's window fields at slot zero.
// Failed parses leave these columns NULL; stored head fields are required to verify a body
// completed by a later continuation.
function stampBatchColumns(data, parsed, chunkIndex){
    if(!parsed || parsed.ok !== true) return;
    data['BATCH_CRC32']  = parsed.batchCrc32;
    data['TOTAL_CHUNKS'] = parsed.totalChunks;
    data['CHUNK_INDEX']  = chunkIndex;
    data['CHUNK_B64']    = parsed.chunkB64;
    if(chunkIndex !== 0) return;
    data['WINDOW_START']     = parsed.windowStart;
    data['WINDOW_END']       = parsed.windowEnd;
    data['ROW_COUNT']        = parsed.rowCount;
    data['BTC_BLOCK_HEIGHT'] = parsed.btcBlockHeight;
}

module.exports = {
    // ATTEST v5 is atomic: DOGE verifies the batch quorum, while BTC re-verifies each served row and leaves rejects inert.
    // One publisher and window has one canonical head: earliest action_index wins, and later heads cannot absorb or push twice.
    // Canonical selection is author-scoped because a key-wide choice would let a foreign head deny the honest publisher.
    async parseBatchHead(params, data, error){

        let wire = await this.batchHeadWire(params, data, error);
        error    = wire.error;

        let assembled = await this.assembleBatchHead(wire.head, wire.mine, error, data['BLOCK_INDEX']);
        error         = assembled.error;
        error         = batchHeadColumnError(this.util, wire.head, error);
        let batch     = assembled.batch;
        let head      = wire.head;

        data['REQUEST_ID'] = head && head.ok ? head.batchKey : '';
        data['VERSION']    = abw.ATTEST_BATCH_HEAD_VERSION;
        data['STATUS']     = error || 'valid';
        stampBatchColumns(data, head, 0);

        getLogger().info("\t ATTEST v5 : batch=" + logField(String(data['REQUEST_ID']).substring(0,16)) + '...' +
                    (head && head.ok ? ' : window=' + logField(head.windowStart) + '-' + logField(head.windowEnd) +
                                       ' rows=' + logField(head.rowCount) +
                                       ' anchor=' + logField(head.btcBlockHeight) +
                                       ' chunks=' + logField(head.totalChunks) : '') +
                    ' : ' + logField(data['STATUS']));

        await this.indexerDb.createAttestationBatchAction(data);

        // The pending hub push uses the open block transaction, committing or rolling back
        // atomically with the action row. It is the chain-rebuild path that serves mirror
        // rows for BTC verification, not an optional delivery optimization.
        if(!error && batch && this.hubClient && this.hubClient.enabled){
            let pushGeneration = await this.indexerDb.getPushGeneration(data['COIN']);
            let payload = this.buildBatchHubPush(batch, data, pushGeneration, data['ACTION_INDEX']);
            let pushId  = await this.indexerDb.enqueueHubPushTx('attest_batch', payload);
            this.indexerDb.stageHubPush({ id: pushId, pushType: 'attest_batch', payload });
        }

        await this.mapper.createMappings(data);
    },

    // The head wire itself: its rail, its layout, the network it names, and this
    // publisher's slice of what is already on chain under its key. Returns the parsed
    // head, that slice, and the verdict.
    async batchHeadWire(params, data, error){
        // DOGE-plane guard. Stored as a verdict rather than hard-returned like the relay
        // legs, because a batch is publisher-broadcast on a known rail: one landing on
        // BTC or LTC is a publisher fault worth a visible row, not an unknown version.
        if(!error && String(this.config['COIN']) !== BATCH_CHAIN)
            error = 'invalid: ATTEST v5 (batches ride the ' + BATCH_CHAIN + ' rail)';

        let head = null;
        if(!error){
            head = abw.parseAttestBatchHead(params);
            if(!head.ok) error = head.status;
        }

        // A batch names the network it covers, and the mirror is network-scoped, so a
        // batch for another network must not be absorbed by this one even when both
        // chains are reachable from one operator's stack.
        if(!error && head.network !== String(this.config['NETWORK']))
            error = 'invalid: NETWORK (batch declares ' + head.network + ')';

        // Everything already on chain under this key, and the slice of it that is this
        // publisher's. The read happens even for a single-wire batch, because the
        // duplicate-head test below needs it whatever the geometry says.
        let author = String(data['SOURCE'] || '');
        let mine   = [];
        if(!error){
            // Author scope must precede the query's row limit because anyone can derive a
            // window key and file wires first; the JS filter is a fail-closed second pass.
            mine = this.authoredBy(await this.indexerDb.getAttestBatchChunks(head.batchKey, author,
                { totalChunks: head.totalChunks, batchCrc32: head.batchCrc32 }), author);
            if(this.canonicalBatchHead(mine))
                error = 'invalid: BATCH_KEY (this publisher already has a head for the window)';
        }

        return { head, mine, error };
    },

    // Reassembly and the batch quorum, the two judgements a head can only reach once
    // every chunk it names is on chain.
    async assembleBatchHead(head, mine, error, processingBlockIndex){
        // Reassemble before quorum verification. An incomplete head delivers nothing;
        // whether the head or final continuation lands last, complete coverage absorbs
        // exactly once and yields the same verdict.
        let batch = null;
        if(!error){
            let stored = (head.totalChunks === 1) ? [] : this.continuationsOfHead(head, mine);
            let assembled = abw.reassembleAttestBatch(head, stored, isAdmissionEra);
            if(assembled.ok) batch = assembled.batch;
            // Incomplete coverage is the ONE failure that is not a verdict: the missing
            // chunks may still be mined. Every other one is the batch's, and is recorded
            // identically on every node from the same bytes.
            else if(assembled.reason !== abw.ATTEST_BATCH_FAIL_REASONS.COVERAGE) error = assembled.status;
        }

        if(!error && batch){
            let quorum = await this.verifyBatchQuorum(batch, processingBlockIndex);
            if(!quorum.ok) error = quorum.error;
        }

        return { batch, error };
    },

    // ATTEST v6 reports only its own wire validity; the head owns the batch verdict, and the chunk completing coverage absorbs it.
    // Slots and reads are author-scoped so foreign chunks cannot occupy a publisher's slot,
    // join its reassembly, or force its head invalid.
    async parseBatchContinuation(params, data, error){
        let wire  = batchContinuationWire(this.config, params, error);
        let chunk = wire.chunk;
        error     = wire.error;

        // One read, scoped to this author and this wire's encoding, serves the head, the
        // geometry check and (once a head exists) the slots taken; rejected rows never appear,
        // so junk neither occupies a slot nor contributes bytes.
        let stored = [], headRow = null;
        if(!error){
            let chunkAuthor = String(data['SOURCE'] || '');
            stored  = this.authoredBy(await this.indexerDb.getAttestBatchChunks(chunk.batchKey, chunkAuthor,
                { totalChunks: chunk.totalChunks, batchCrc32: chunk.batchCrc32 }), chunkAuthor);
            headRow = this.canonicalBatchHead(stored);
        }

        error = batchContinuationGeometryError(headRow, chunk, error);

        // A filled slot cannot be refilled, making replays inert. With a head, only its
        // encoding's slots count; without a head, this publisher's slot in any encoding
        // counts, so competing pre-head encodings cannot reserve the same slot.
        if(!error && headRow){
            const taken = this.continuationsOfHead(this.headFromRow(headRow), stored);
            if(taken.some(r => Number(r.version) === abw.ATTEST_BATCH_CONTINUATION_VERSION &&
                               Number(r.chunk_index) === chunk.chunkIndex))
                error = 'invalid: CHUNK_INDEX (duplicate)';
        } else if(!error &&
                  await this.indexerDb.attestBatchSlotTaken(chunk.batchKey, String(data['SOURCE'] || ''), chunk.chunkIndex)){
            error = 'invalid: CHUNK_INDEX (duplicate)';
        }

        stampBatchContinuation(this, data, chunk, error);

        await this.indexerDb.createAttestationBatchAction(data);

        if(!error && headRow)
            await this.absorbCompletedBatch(headRow, stored, chunk, data);

        await this.mapper.createMappings(data);
    },

    // Batch identity is (key, author), so foreign wires cannot occupy slots or corrupt reassembly.
    // Source is the wire's authenticated actions.source_id; an unresolvable author scopes to
    // no rows and fails closed, leaving its multi-chunk batch incomplete.
    authoredBy(rows, author){
        let scope = String(author || '');
        if(scope.length === 0) return [];
        return (rows || []).filter(r => String(r.source || '') === scope);
    },

    // In an author-partitioned set, the earliest valid v5 slot zero by total action_index order
    // is canonical. This makes later heads non-absorbing duplicates and gives continuations
    // one stable head against which to validate geometry.
    canonicalBatchHead(rows){
        let heads = (rows || []).filter(r => Number(r.version) === abw.ATTEST_BATCH_HEAD_VERSION &&
                                             Number(r.chunk_index) === 0);
        if(heads.length === 0) return null;
        return heads.reduce((best, r) => (Number(r.action_index) < Number(best.action_index)) ? r : best);
    },

    // A head accepts only continuation slots declaring its chunk count and body CRC, excluding
    // another encoding by the same publisher. Both completion paths use this identical set,
    // so wire arrival order cannot change reassembly.
    continuationsOfHead(head, rows){
        return (rows || []).filter(r => Number(r.version) === abw.ATTEST_BATCH_CONTINUATION_VERSION &&
                                        Number(r.chunk_index) >= 1 &&
                                        Number(r.total_chunks) === head.totalChunks &&
                                        String(r.batch_crc32) === head.batchCrc32);
    },

    // Rebuild a stored v5 head so continuation completion uses the same byte path as head completion.
    // Network comes from this node because mismatched heads are refused before becoming valid;
    // the one-network-per-database invariant keeps the reconstructed value identical.
    headFromRow(row){
        return {
            ok:             true,
            batchKey:       String(row.request_id),
            network:        String(this.config['NETWORK']),
            windowStart:    Number(row.window_start),
            windowEnd:      Number(row.window_end),
            rowCount:       Number(row.row_count),
            btcBlockHeight: Number(row.btc_block_height),
            batchCrc32:     String(row.batch_crc32),
            totalChunks:    Number(row.total_chunks),
            chunkB64:       String(row.chunk_b64)
        };
    }
};
