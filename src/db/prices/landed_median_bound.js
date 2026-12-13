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
 * The argument of the strict landed bound for a block h read under the strict rule, at and
 * above price_landed_median_bound_activation. A batch records its block's protocol time. Every block above h stamps above the median of the eleven stamps
 * below it, and that median never falls as the chain grows, so every block above h stamps
 * above M(h), the median of raw(h) down to raw(h-10). Binding batch_block_time < min(T(h),
 * M(h) + 1) therefore keeps out every batch landing at h or above, while the barrier's wait
 * for landed block h-1 covers every batch below h. On a median-time network T(h) is already
 * at or below M(h), so the argument is T(h) and the read stays as it was.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../consensus/gate_registry.js');
const protocolTime = require('../../consensus/protocol_time.js');
const { PRICE_CLOCK_WINDOW_UNAVAILABLE } = require('../../consensus/fault_guard.js');

const MEDIAN_BOUND_GATE = 'price_landed_median_bound_activation.PRICE_LANDED_MEDIAN_BOUND_ACTIVATION';

// Whether the strict bound of this block takes the median cap. Only a strict read binds,
// and a median-time network skips it because its clock already sits at or below the cap.
function medianBoundActive(config, blockHeight, landedStrict){
    if(!landedStrict) return false;
    if(protocolTime.isProtocolTimeMtpActive(config['NETWORK'])) return false;
    return gateRegistry.activeAt(MEDIAN_BOUND_GATE, config['NETWORK'], config['COIN'], blockHeight, null) === true;
}

// min(T(h), M(h) + 1) from the block's protocol time and the stamps of h down to h-10,
// newest first. Null unless the window holds a full span of positive integer stamps.
function medianBound(blockTime, window){
    if(!Array.isArray(window) || window.length !== protocolTime.MEDIAN_TIME_SPAN) return null;
    if(!window.every(t => Number.isSafeInteger(t) && t > 0)) return null;
    let median = protocolTime.medianTimePast(window);
    let t = Number(blockTime);
    if(median === null || !Number.isFinite(t)) return null;
    return Math.min(t, median + 1);
}

// The stamps of blocks h down to h-10 from the chain's stored blocks, newest first, read once
// per height and kept until the next height or a rollback clears it with the block-time memos.
// Throws when any of the eleven is missing, so the block retries rather than read unbound.
async function stampWindow(source, blockHeight){
    let key = Number(blockHeight);
    let memo = source._stampWindowCache;
    if(memo && memo.block_index === key) return memo.window;
    let rows = await source.getStoredBlockTimeWindows([key], protocolTime.MEDIAN_TIME_SPAN - 1, { strict: true });
    let byIndex = new Map((Array.isArray(rows) ? rows : []).map(r => [Number(r.block_index), Number(r.block_time)]));
    let window = [];
    for(let i = 0; i < protocolTime.MEDIAN_TIME_SPAN; i++){
        let t = byIndex.get(key - i);
        if(!Number.isSafeInteger(t) || t <= 0)
            throw windowUnavailable('no stored stamp for block ' + (key - i) + ' below block ' + key);
        window.push(t);
    }
    // A rollback that cleared the memo while this read was in flight may have replaced
    // these stamps, so only a memo left untouched since the read began is refilled.
    if(source._stampWindowCache === memo) source._stampWindowCache = { block_index: key, window: window };
    return window;
}

// The refusal is tagged with the infra-fault code, so a catch that records a verdict rethrows it.
function windowUnavailable(detail){
    let error = new Error('median bound: ' + detail);
    error.code = PRICE_CLOCK_WINDOW_UNAVAILABLE;
    return error;
}

// The strict bound's argument for a read at blockHeight: the capped clock when the cap binds,
// the block's own time otherwise. db is the database the price read runs on; the stamps come
// from the chain's decoder when the indexer holds one, and from db itself otherwise.
async function medianBoundTime(db, blockHeight, blockTime, active){
    if(!active) return blockTime;
    let source = (db.indexer && db.indexer.decoderDb) || db;
    let bound = medianBound(blockTime, await stampWindow(source, blockHeight));
    if(bound === null) throw windowUnavailable('no bound for block ' + blockHeight);
    return bound;
}

module.exports = { MEDIAN_BOUND_GATE, medianBoundActive, medianBound, medianBoundTime };
