/*
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC, https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available; contact
 * legal@dankest.llc.
 */

'use strict';

// Why a mirror-resolved capability row is still held, with bounded per-row backoff.
// A held row stalls this chain's block loop at the proof barrier, and without the
// reason a stuck row cannot be told apart from a slow checkpoint (the hub answered
// 404 or 503, or served a proof that does not verify). Diagnostic only: it never
// changes the verdict and never throws.

const INTERVAL_MS = 60000;
const MAX_INTERVAL_MS = 60 * 60 * 1000;
const MAX_ROWS = 64;

function heldKey(row){
    return [row && row.snapshot_block, row && row.capability, row && row.signing_pubkey].join('|');
}

function unavailableReason(reason){
    return /^HTTP (404|503)(?:\b|$)/.test(String(reason).trim().toUpperCase());
}

function createHeldLog(options = {}){
    const now = options.now || (() => Date.now());
    const warn = options.warn;
    const entries = new Map();

    function logHeld(row, reason){
        try {
            const key = heldKey(row);
            const at = now();
            const normalizedReason = String(reason);
            const previous = entries.get(key);
            const sameReason = previous && previous.reason === normalizedReason;
            if(sameReason && at - previous.loggedAt < previous.interval) return false;
            const interval = sameReason && unavailableReason(normalizedReason)
                ? Math.min(previous.interval * 2, MAX_INTERVAL_MS) : INTERVAL_MS;
            entries.delete(key);
            entries.set(key, { loggedAt: at, reason: normalizedReason, interval });
            while(entries.size > MAX_ROWS) entries.delete(entries.keys().next().value);
            warn('Capability snapshot proof held for snapshot_block ' + String(row && row.snapshot_block) +
                ' capability ' + String(row && row.capability) + ': ' + normalizedReason.slice(0, 200));
            return true;
        } catch(e){
            return false;
        }
    }

    logHeld.clear = row => {
        try { return entries.delete(heldKey(row)); }
        catch(e){ return false; }
    };
    return logHeld;
}

function createHeldRetrySummary(warn){
    const reasons = new Map();
    let lowest = null;
    let highest = null;
    return {
        note(row, reason){
            try {
                const name = String(reason).slice(0, 200);
                reasons.set(name, (reasons.get(name) || 0) + 1);
                const block = Number(row && row.snapshot_block);
                if(!Number.isFinite(block)) return false;
                if(lowest === null || block < lowest) lowest = block;
                if(highest === null || block > highest) highest = block;
                return true;
            } catch(e){
                return false;
            }
        },
        log(){
            try {
                const counts = Array.from(reasons).sort((left, right) => left[0].localeCompare(right[0]))
                    .map(([reason, count]) => reason + '=' + count).join(', ') || 'none';
                warn('Capability snapshot proof retry summary: held by reason ' + counts +
                    '; snapshot_block lowest=' + String(lowest === null ? 'none' : lowest) +
                    ' highest=' + String(highest === null ? 'none' : highest));
                return true;
            } catch(e){
                return false;
            }
        },
    };
}

module.exports = { createHeldLog, createHeldRetrySummary };
