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
 * XChain Indexer - Utility: ATTEST response-mirror lap scan
 *
 * The armed form of the per-block mirror applier pass. Below the lap-scan height the pass
 * takes the first ten applicable requests in the total order, so ten requests whose mirror
 * rows can never verify hold every slot until their deadlines. Above it the pass walks the
 * LOCAL pending set in pinned laps, dispatches every applicable request it reaches, and
 * charges the per-block cap only to requests that actually bind.
 *
 * THE CONSIDERED SET IS LOCAL. Which requests a block examines, and where the next block
 * resumes, are functions of local request rows and of binds alone. A row that fails
 * verification writes nothing and takes no slot, so a node whose hub holds an inert row
 * and a node whose hub does not examine the same requests and bind the same ones.
 *
 * THE LAP. A lap opens at block s over the requests pending at s (block_index <= s) and
 * fixes its per-block budget there: max(FLOOR, ceil(N_s / LAP_BLOCKS)) rows, N_s the
 * local pending count. Each block of the lap examines that many rows in the total order
 * (block_index, action_index) from the persisted position, or stops early on its tenth
 * bind. The lap holds at most N_s <= LAP_BLOCKS * budget rows and the order is append-only,
 * so a lap ends within LAP_BLOCKS blocks plus one block for each of its blocks that stops
 * on the bind cap, whatever the arrival rate, the deadlines chosen or the request ids. A
 * request whose row is readable at block a is therefore examined by a + 2 * LAP_BLOCKS - 1,
 * plus one block for each block in between that stops on the bind cap (ten binds each).
 *
 * THE COST. Once the pending set passes the floor, a readable response can wait up to
 * 2 * LAP_BLOCKS - 1 blocks for its turn, where the prefix pass would bind it at once when
 * nothing inert sat ahead of it.
 *
 * The lap position rides on the blocks row (db/blocks/attest_mirror_lap.js), so a reorg
 * that removes a block row rewinds the scan with it.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../consensus/gate_registry');
const { ATTEST_MAX_MIRROR_APPLIES_PER_BLOCK } = require('../../actions/attest/constants.js');

const LAP_SCAN_KEY = 'attest_mirror_lap_scan_activation.ATTEST_MIRROR_LAP_SCAN_ACTIVATION';

// CONSENSUS. Blocks a lap may span when no block hits the bind cap. Six keeps the
// readable-to-examined bound (2 * 6 - 1 = 11 blocks) inside the shortest provider window,
// llm's 20 blocks, with room for mirror lag and for blocks that fill the bind cap.
const ATTEST_MIRROR_LAP_BLOCKS = 6;

// CONSENSUS. The least rows a lap examines per block, so a pending set of up to this size
// is walked whole every block and an honest response binds at its first readable block.
const ATTEST_MIRROR_LAP_FLOOR_ROWS = 500;

// Page size for the local read. NOT consensus: pages are disjoint consecutive slices of
// one total order, so a node paging at another size examines the same rows.
const LAP_PAGE_ROWS = 500;

// Whether the lap scan governs the pass at the APPLYING block.
function isLapScanActive(network, blockIndex){
    return gateRegistry.activeAt(LAP_SCAN_KEY, network, null, blockIndex, null);
}

function rowKey(row){
    return { block_index: Number(row.block_index), action_index: Number(row.action_index) };
}

// The total order (block_index, action_index). The read already returns it; the window is
// re-sorted on it anyway, as the selector re-sorts its items, so dispatch never rests on
// the order a read handed back.
function byTotalOrder(a, b){
    return (Number(a.block_index) - Number(b.block_index)) || (Number(a.action_index) - Number(b.action_index));
}

// Read the lap's next rows in the total order from `after`, up to the lap's per-block budget.
// `ended` is true when the lap has no rows left past the last one returned: the read came
// back short, or reached a request admitted after the lap opened.
async function readLapWindow(db, blockIndex, lap, rows, after){
    rows = rows || [];
    after = (after === undefined) ? lap.after : after;
    while(rows.length < lap.lap_rows){
        let want = Math.min(LAP_PAGE_ROWS, lap.lap_rows - rows.length);
        let page = await db.getAttestationRequestsAwaitingMirrorResponse(blockIndex, want, after);
        let inLap = (page || []).filter(r => Number(r.block_index) <= lap.lap_start);
        for(let r of inLap) rows.push(r);
        if(inLap.length < want) return { lap, rows, ended: true };
        after = rowKey(inLap[inLap.length - 1]);
    }
    return { lap, rows, ended: false };
}

// Open a lap at this block. The budget needs the local pending count only when the set
// outgrows the floor; a set that fits under it is the whole lap and is read here in full.
async function openLap(db, blockIndex){
    let lap = { lap_start: Number(blockIndex), lap_rows: ATTEST_MIRROR_LAP_FLOOR_ROWS, after: null };
    let window = await readLapWindow(db, blockIndex, lap);
    if(window.ended) return window;
    let pending = Number(await db.countAttestationRequestsAwaitingMirrorResponse(blockIndex)) || 0;
    lap.lap_rows = Math.max(ATTEST_MIRROR_LAP_FLOOR_ROWS, Math.ceil(pending / ATTEST_MIRROR_LAP_BLOCKS));
    if(lap.lap_rows === window.rows.length) return window;
    return readLapWindow(db, blockIndex, lap, window.rows, rowKey(window.rows[window.rows.length - 1]));
}

// This block's rows: the persisted lap's next slice, or a fresh lap when there is none or
// the persisted lap has nothing left, so no block is spent on an exhausted lap.
async function lapWindowFor(db, blockIndex){
    let prior = await db.getAttestationMirrorLapCursor(blockIndex);
    if(prior && Number(prior.lap_start) <= Number(blockIndex)){
        let window = await readLapWindow(db, blockIndex, prior);
        if(window.rows.length > 0 || !window.ended) return window;
    }
    return openLap(db, blockIndex);
}

function requestIdOf(row){
    return String((row && row.request_id) || '').toLowerCase();
}

// Dispatch the window's applicable requests in the total order and stop on the tenth bind.
// `last` is the last row examined, the position the next block resumes after. An item is
// taken out of the map when dispatched, so a request is dispatched at most once per block.
async function dispatchLapWindow(actions, rows, items, blockIndex, blockTime, applyMirrorCandidates){
    let byId  = new Map(items.map(item => [requestIdOf(item.request), item]));
    let bound = 0;
    let last  = null;
    for(let row of rows){
        last = row;
        let item = byId.get(requestIdOf(row));
        if(!item) continue;
        byId.delete(requestIdOf(row));
        if(await applyMirrorCandidates(actions, item, blockIndex, blockTime)) bound++;
        if(bound >= ATTEST_MAX_MIRROR_APPLIES_PER_BLOCK) return { stopped: true, last, bound };
    }
    return { stopped: false, last, bound };
}

// The armed pass. Every read finishes before the first dispatch, so nothing written during
// the pass changes which requests this block considers.
async function processLapScan(util, deps, actions, db, blockIndex, blockTime, hooks){
    let network  = db.config['NETWORK'];
    let window   = await lapWindowFor(db, blockIndex);
    window.rows.sort(byTotalOrder);
    let ids      = window.rows.map(requestIdOf);
    let mirrored = ids.length
        ? (await db.getMirroredAttestationResponses(network, ids, blockTime, blockIndex)) || [] : [];
    let items    = ids.length ? util.orderedApplicableAttestationItems(mirrored, window.rows, blockIndex,
                                                                     blockTime, network, db.config['COIN']) : [];
    hooks.logEmptyAttestationPass(deps, db, network, blockIndex, blockTime,
        { applicable: items, pendingSeen: window.rows.length, mirrorSeen: mirrored.length });
    let pass = await dispatchLapWindow(actions, window.rows, items, blockIndex, blockTime,
                                       hooks.applyMirrorCandidates);
    // An empty window always ends its lap, so `last` is set whenever the lap carries on.
    let done = window.ended && !pass.stopped;
    let next = done ? null
        : { lap_start: window.lap.lap_start, lap_rows: window.lap.lap_rows, after: rowKey(pass.last) };
    db.stageAttestationMirrorLapCursor(blockIndex, next);
    return { examined: window.rows.length, bound: pass.bound, lap: next };
}

module.exports = {
    isLapScanActive,
    processLapScan,
    ATTEST_MIRROR_LAP_BLOCKS,
    ATTEST_MIRROR_LAP_FLOOR_ROWS,
};
