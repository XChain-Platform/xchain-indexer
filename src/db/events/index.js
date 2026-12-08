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
 * XChain Indexer - Database mixin: events
 * 
 * The queries over the events table family in src/sql/. Installed onto Database.prototype by
 * db/index.js, so call sites stay this.db.<method>().
 *
 ********************************************************************/

const path    = require('path');
// Single decoder for the decoder's REORG event payload, shared with the getreorghistory RPC
// so the array-of-{block_index, block_hash} contract is defined once. Pure leaf module (no
// requires of its own), so no cycle.
const reorgHistoryQuery = require('../../api/reorg_history_query');

// The fail-loud cursor checks getReorgsSince runs before and after its REORG read.
const cursorGuards = require('./reorg_cursor_guards.js');

// The rate-limited warn getReorgHealthStats logs when a REORG-marker read fails.
const reorgHealthWarn = require('./reorg_health_warn.js');

const malformedReorgAudit = require('./malformed_reorg_audit.js');

const { getLogger } = require('../../observability/index.js');

// Reason reported for a clear row that lifts nothing (same text as the decoder's reader).
const UNAUDITED_CLEAR_REASON = 'unreadable or unaudited REORG_HALT_CLEARED row, treated as a live halt';
const HALT_SCAN_LIMIT = 1000;
const HALT_SCAN_LIMIT_REASON = 'REORG_HALT history exceeded the safe scan bound';

// Check a clear row's payload carries the reason bar `xchain-node clear-reorg-halt` writes.
// Same rule as isAuditedClear in xchain-decoder/src/db/reorg_halt.js, which is the source of truth.
function isAuditedClear(payload){
    if(payload == null || typeof payload !== 'object' || Array.isArray(payload)) return false;
    return typeof payload.reason === 'string' && payload.reason.trim().length >= 8;
}

function haltRowPayload(row){
    return (row && row.data != null) ? String(row.data) : null;
}

function parseHaltPayload(row){
    let data = row && row.data;
    try { return (typeof data === 'string') ? JSON.parse(data) : data; }
    catch (_) { return null; }
}

function foldHaltRows(rows){
    let state = { halted: false, id: null, payload: null };
    for(let row of [...rows].reverse()){
        let payload = parseHaltPayload(row);
        if(row.code === 'REORG_HALT'){
            state = { halted: true, id: Number(row.id), payload: haltRowPayload(row) };
        } else if(!isAuditedClear(payload)){
            state = { halted: true, id: Number(row.id), payload: UNAUDITED_CLEAR_REASON +
                ((row.data != null) ? ': ' + String(row.data).slice(0, 200) : '') };
        } else if(!state.halted){
            state = { halted: false, id: null, payload: null };
        } else {
            let hasTarget = Object.prototype.hasOwnProperty.call(payload, 'cleared_halt_id');
            let target = Number(payload.cleared_halt_id);
            if(!hasTarget || (Number.isSafeInteger(target) && target === state.id))
                state = { halted: false, id: null, payload: null };
        }
    }
    return { halted: state.halted, payload: state.payload };
}

module.exports = {

    // The getreorghistory page: recent decoder REORG events above `sinceId`. Newest-first,
    // the opposite of getReorgsSince below, because a caller checking whether a RECENT reorg
    // happened must see the relevant rows before `limit` truncates the page. `id` is the
    // decoder's monotonic events id, and the limit is bounded upstream so a peer can never
    // make this node serialize an unbounded events scan.
    //
    // This one reads the DECODER schema: the caller invokes it on decoderDb, not indexerDb.
    async getReorgEventsSince(sinceId, limit){
        return await this.doQuery(
            `SELECT id, data FROM events WHERE code = 'REORG' AND id > ? ORDER BY id DESC LIMIT ?`,
            [sinceId, limit]);
    },

    // Get EVERY decoder reorg event newer than the one the indexer last processed, oldest
    // first, each as {id, block_index} where block_index is that event's deepest (lowest)
    // orphaned block. A single-newest-event reader would drop the older, deeper reorg when
    // two reorgs land between indexer iterations and the newer one is shallower, leaving
    // orphaned rows below the rollback point.
    // Processing the full set (and rolling back to the minimum block across it) closes that
    // gap. afterId is the decoder event id from getLastProcessedReorgId (null = none yet).
    //
    // `cursorWitness` (optional #2735): { time, hash } captured for the cursor's decoder REORG
    // event when the marker was recorded. Any non-null afterId gets the cursor-row existence
    // check (and the over-cursor guard on an empty read); a witness adds the time/hash match.
    async getReorgsSince(afterId, cursorWitness){
        let query, args;
        if(afterId === null || afterId === undefined){
            query = `SELECT id, data FROM events WHERE code='REORG' ORDER BY id ASC`;
            args  = [];
        } else {
            query = `SELECT id, data FROM events WHERE code='REORG' AND id > ? ORDER BY id ASC`;
            args  = [Number(afterId)];
        }
        // #2735: before the id>afterId select, the cursor's own decoder REORG row must still
        // exist and, for a witnessed marker, still match (the guard's header says why).
        if(afterId !== null && afterId !== undefined)
            await cursorGuards.assertCursorWitness(this, afterId, cursorWitness);
        // doQueryStrict (not doQuery): this runs on decoderDb, which never opens a
        // transaction, so doQuery would collapse any read fault to [] - indistinguishable
        // from "no unprocessed reorgs". That silently suppresses the rollback trigger and
        // lets the catch-up loop commit and publish blocks on un-rolled-back old-chain
        // state. Throwing instead aborts the pass with no block committed; runBlockLoop does
        // not catch it, so the process exits and the supervisor restart retries from the
        // committed cursor. Mirrors the throwing sibling read on the indexer side.
        let results = await this.doQueryStrict(query, args);
        // Incarnation guard (/ RE-1): an empty read under a cursor above the decoder's newest
        // REORG id means an out-of-band decoder rebuild, and it throws (see the guard's header).
        if(afterId !== null && afterId !== undefined && results.length === 0)
            await cursorGuards.assertCursorNotAboveNewest(this, afterId);
        let reorgs = [];
        for(let row of results){
            // ONE decoder for the decoder's REORG payload, shared with the getreorghistory
            // RPC (reorg-history-query.parseReorgEvent). Two hand-rolled copies of the
            // array-of-{block_index, block_hash} contract, with different acceptance rules,
            // let a payload reshape be absorbed by one and silently dropped by the other: the
            // hub-facing RPC answering "not orphaned" while this path still rolled back, or the
            // reverse. Defining the contract once means a reshape breaks in exactly one place.
            // min_block_index is the deepest (lowest) orphaned block, the rollback target.
            // parseReorgEvent swallows a JSON parse fault and yields no blocks, which lands on
            // the same LOUD drop below that the old inline try/catch did.
            let block_index = reorgHistoryQuery.parseReorgEvent(row).min_block_index;
            // A malformed or empty payload must never be treated as a valid rollback target
            // (a null/non-finite block_index here would let `lastIndexerBlock >= null` coerce
            // true and call rollback(null), whose predicates match no rows - a silently missed
            // rollback). We SKIP rather than throw - a benign payload reshape must not halt
            // indexing, and three regression tests pin skip-not-throw - but the skip must not be
            // SILENT: getLastProcessedReorgId can later advance the cursor PAST this id via a
            // newer well-formed marker, permanently losing this rollback with zero operator
            // signal. Log LOUD (the decoder REORG contract is [{block_index, block_hash}]) so a
            // payload-shape drift pages the operator instead of rotting.
            if(!Number.isFinite(block_index)){
                malformedReorgAudit.recordMalformedReorgDrop(row.id);
                getLogger().error('getReorgsSince: DROPPING malformed REORG event id=' + row.id +
                    ' (afterId=' + afterId + '): payload yields no finite block_index, so it has no ' +
                    'rollback target and the cursor may later pass this id and miss the rollback. ' +
                    'Expected decoder contract [{block_index, block_hash}]; got data=' +
                    String(row.data).slice(0, 200));
                continue;
            }
            reorgs.push({ id: Number(row.id), block_index: block_index });
        }
        return reorgs;
    },

    // #2736: probe for a durable REORG_HALT marker the decoder writes when it halts (e.g. a
    // reorg deeper than it can safely rewind). getReorgsSince only ever selects code='REORG',
    // so without this a halted decoder is invisible to the indexer and merely presents as idle
    // or lagging. Runs on decoderDb with the SAME throwing read contract as getReorgsSince
    // (doQueryStrict): a swallowed read fault must not masquerade as "not halted". Returns
    // { halted:boolean, payload:(string|null) } - the payload is the marker's `data` column
    // (operator context: why the decoder halted), null when not halted or absent.
    //
    // A clear lifts only the live halt id it names. For an audited newest clear, replay a
    // bounded history oldest-first, matching xchain-decoder readReorgHaltState, so a delayed
    // clear cannot hide a later halt. Legacy audited clears without a target still lift the
    // live halt. More history than the shared bound fails closed.
    // Fail-closed: a row whose code is missing or unreadable still counts as halted, because
    // "we could not tell" must never reach a caller as "not halted".
    // A clear row lifts the halt only when its payload is audited, exactly as the decoder
    // reads it: an unparseable or reason-less clear stays a live halt on both sides, and its
    // payload is then the unaudited-clear reason plus a snippet of the row's data.
    async isReorgHalted(){
        let rows = await this.doQueryStrict(
            `SELECT id, code, data FROM events WHERE code IN ('REORG_HALT','REORG_HALT_CLEARED') ORDER BY id DESC LIMIT 1`);
        if(rows.length === 0) return { halted: false, payload: null };
        if(rows[0].code === 'REORG_HALT_CLEARED'){
            let data = rows[0].data;
            let payload = parseHaltPayload(rows[0]);
            if(isAuditedClear(payload)){
                let history = await this.doQueryStrict(
                    `SELECT id, code, data FROM events WHERE code IN ('REORG_HALT','REORG_HALT_CLEARED') ORDER BY id DESC LIMIT ${HALT_SCAN_LIMIT + 1}`);
                if(!Array.isArray(history))
                    return { halted: true, payload: UNAUDITED_CLEAR_REASON };
                if(history.length > HALT_SCAN_LIMIT)
                    return { halted: true, payload: HALT_SCAN_LIMIT_REASON };
                return foldHaltRows(history);
            }
            return { halted: true, payload: UNAUDITED_CLEAR_REASON + ((data != null) ? ': ' + String(data).slice(0, 200) : '') };
        }
        return { halted: true, payload: (rows[0].data != null) ? String(rows[0].data) : null };
    },

    // Get the decoder event id of the most-recent reorg the indexer has already recorded,
    // or null if none. getReorgsSince() selects every decoder reorg with an id greater than
    // this value - an IDENTITY check, not a block-height compare.
    async getLastProcessedReorgId(){
        // Scan REORG markers newest-first and return the newest one that carries a decoder_event_id
        // (REORG-4). The previous code inspected ONLY the single newest row and returned null if it
        // was a legacy plain-block-number payload - so on a partially-migrated DB whose newest marker
        // is legacy but older markers are new-format, it wrongly reported "no reorg ever processed",
        // and getReorgsSince(null) then re-replayed the decoder's entire reorg history (a massive
        // spurious rollback). Scanning back finds the real cursor whenever any new-format marker
        // exists. LIMIT bounds the scan; new-format markers are the steady state, so in practice this
        // returns on the first row.
        let query = `SELECT data FROM events WHERE code='REORG' ORDER BY id DESC LIMIT 200`;
        // doQueryStrict (not doQuery): symmetry with getReorgsSince/createReorg. A swallowed
        // read fault here would return [] -> null, indistinguishable from "no reorg ever
        // processed", causing getReorgsSince(null) to replay the entire decoder reorg history.
        // Fail loud so the cursor read cannot silently collapse into a full-history rollback.
        let results = await this.doQueryStrict(query);
        if(results.length === 0)
            return null;
        for(let row of results){
            try {
                let parsed = JSON.parse(row["data"]);
                if(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.decoder_event_id !== undefined)
                    return Number(parsed.decoder_event_id);
            } catch(e){
                // Legacy plain-block-number rows carry no decoder event id; keep scanning.
            }
        }
        // Only legacy markers found. Returning null makes getReorgsSince replay the full decoder reorg
        // history; on a synced node upgraded from a pre-decoder_event_id release that has not reorged
        // since, that is a large spurious rollback. We deliberately do NOT auto-seed a baseline here
        // (that could silently skip a reorg that landed between the last legacy-scheme processing and
        // the upgrade); warnOnLegacyReorgCursor() surfaces the condition at startup so an operator can
        // do the one-time clean reindex the platform already treats as the norm.
        return null;
    },

    // #2735: read back the stored witness ({ time, hash }) for the CURRENT reorg cursor - the
    // newest new-format marker, the same one getLastProcessedReorgId returns an id for. Returns
    // null when that marker predates the witness columns (legacy), so getReorgsSince skips
    // only the time/hash match and keeps its other cursor checks. Runs on the indexer
    // marker DB (doQueryStrict symmetry with getLastProcessedReorgId).
    async getLastProcessedReorgWitness(){
        let results = await this.doQueryStrict(
            `SELECT data, witness_time, witness_hash FROM events WHERE code='REORG' ORDER BY id DESC LIMIT 200`);
        for(let row of results){
            try {
                let parsed = JSON.parse(row["data"]);
                if(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.decoder_event_id !== undefined){
                    if(row.witness_time != null && row.witness_hash != null)
                        return { time: row.witness_time, hash: String(row.witness_hash) };
                    return null; // newest new-format marker predates the witness columns
                }
            } catch(e){ /* legacy bare-number row; keep scanning */ }
        }
        return null;
    },

    // #2735: capture the witness ({ time, hash }) for a decoder REORG event by id, so the caller
    // can persist it via createReorg. Runs on decoderDb (SELECT time, data ... code='REORG').
    // Returns null when the event is absent. doQueryStrict for the throwing read contract shared
    // with getReorgsSince.
    async getReorgEventWitness(decoder_event_id){
        let rows = await this.doQueryStrict(
            `SELECT time, data FROM events WHERE id = ? AND code='REORG'`, [Number(decoder_event_id)]);
        if(rows.length === 0) return null;
        return { time: rows[0].time, hash: this.hashReorgData(rows[0].data) };
    },

    // Startup probe: warn loudly if the indexer has REORG markers but NONE carry a decoder_event_id
    // (all legacy format). On a synced node that means the first reorg detection after upgrade would
    // replay the decoder's entire reorg history (REORG-4). Surfaced, not auto-fixed, because there is
    // no safe way to derive the correct new-format cursor from legacy rows. No-op on a clean DB.
    async warnOnLegacyReorgCursor(){
        try {
            let rows = await this.doQuery(`SELECT data FROM events WHERE code='REORG' ORDER BY id DESC LIMIT 200`);
            if(rows.length === 0) return;
            let hasNewFormat = false;
            for(let row of rows){
                try {
                    let parsed = JSON.parse(row["data"]);
                    if(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.decoder_event_id !== undefined){
                        hasNewFormat = true; break;
                    }
                } catch(e){ /* legacy row */ }
            }
            if(!hasNewFormat)
                getLogger().warn('Reorg cursor invariant: all REORG event markers are legacy (no decoder_event_id). ' +
                    'The next reorg detection would replay the full decoder reorg history. A clean genesis reindex ' +
                    'is recommended to restore the new-format cursor.');
        } catch(e){
            getLogger().warn('Reorg cursor invariant probe failed (non-fatal):', e.message);
        }
    },

    // Handle creating a record of a block reorg. Persists the decoder event id alongside the
    // block index so reorgs can be matched by identity (see getLastProcessedReorgId), not by
    // block-height magnitude - which silently misses every reorg after the first.
    // `witnessTime`/`witnessHash` (optional #2735) witness the decoder REORG event this marker
    // records: its `time` and a sha256 of its `data` payload, captured so getReorgsSince can
    // later detect an out-of-band decoder rebuild that reused this cursor id for a different
    // event. NULL when the caller does not supply them (legacy behavior / back-compat).
    async createReorg(block_index, decoder_event_id, witnessTime, witnessHash){
        let payload = JSON.stringify({ block_index: Number(block_index), decoder_event_id: Number(decoder_event_id) });
        let query = `INSERT INTO events (time, code, data, witness_time, witness_hash) values (now(), 'REORG', ?, ?, ?)`;
        let args  = [payload, (witnessTime != null ? witnessTime : null), (witnessHash != null ? String(witnessHash) : null)];
        // doQueryStrict (not doQuery): this marker advances the processed-reorg cursor and runs
        // outside any transaction, where doQuery would swallow an INSERT failure into []. A
        // swallowed failure leaves the cursor un-advanced while the loop replays past minReorgBlock,
        // so the next iteration re-detects the same reorg and performs a full spurious re-rollback of
        // already-canonical blocks (plus a redundant push-generation bump + hub retractions). Throwing
        // instead crashes to a clean restart where the committed rollback makes the reorg a no-op and
        // the marker is retried, matching the crash-safety ordering the call site documents.
        let results = await this.doQueryStrict(query, args);
    },

    // Read-only reorg observability counters for the /health payload (#1813): the total
    // number of processed REORG markers (one per orphaned block, so one depth-5 reorg
    // counts 5), plus the block index and timestamp of the most recent
    // one. Sourced from the durable REORG markers in the events table (see createReorg).
    // Reads strictly but never throws: a field whose read fails stays null, because the
    // dashboard reads null as "not read this tick" and a 0 as a real count to rebaseline on.
    async getReorgHealthStats(){
        let stats = { reorgsProcessed: null, lastReorgBlock: null, lastReorgAt: null };
        let stage = 'count';
        try {
            let countRows = await this.doQueryStrict("SELECT COUNT(*) AS n FROM events WHERE code='REORG'");
            if(countRows.length > 0 && countRows[0].n != null)
                stats.reorgsProcessed = Number(countRows[0].n);
            stage = 'last-marker';
            let lastRows = await this.doQueryStrict("SELECT time, data FROM events WHERE code='REORG' ORDER BY id DESC LIMIT 1");
            if(lastRows.length > 0){
                let ms = new Date(lastRows[0].time).getTime();
                stats.lastReorgAt = Number.isFinite(ms) ? ms : null;
                try {
                    let parsed = JSON.parse(lastRows[0].data);
                    if(parsed && typeof parsed === 'object' && parsed.block_index != null)
                        stats.lastReorgBlock = Number(parsed.block_index);
                } catch(e){ /* legacy/plain payload: leave lastReorgBlock null */ }
            }
        } catch(e){
            // DB unreachable / events table absent; return the null-safe defaults, and
            // log the failure at warn, rate-limited, so a blind meter leaves a trace.
            reorgHealthWarn.warnReorgHealthReadFailed(stage, e);
        }
        return stats;
    },


    // The most recent durable TRAIN_ACTIVATION_HALT marker, or an empty list when the halt
    // has never been recorded. The caller writes the marker only once, so this is what
    // makes the write idempotent across restarts.
    async getLatestTrainActivationHaltEvent(){
        return await this.doQuery(
            "SELECT id FROM events WHERE code='TRAIN_ACTIVATION_HALT' ORDER BY id DESC LIMIT 1");
    },

    // Write that marker. events.data is a VARCHAR(250), so the caller passes the
    // machine-readable fields already serialized and truncated, never the prose reason.
    async recordTrainActivationHaltEvent(payload){
        await this.doQuery(
            "INSERT INTO events (time, code, data) values (now(), 'TRAIN_ACTIVATION_HALT', ?)", [payload]);
    },

};
