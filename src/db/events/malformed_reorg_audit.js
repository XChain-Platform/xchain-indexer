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
 * XChain Indexer - Malformed decoder REORG process audit
 *
 ********************************************************************/

'use strict';

const { getRegistry } = require('../../observability/index.js');

const MAX_RETAINED_IDS = 1000;
const METRIC_NAME = 'xchain_indexer_malformed_reorg_events_total';

const firstSeenById = new Map();
let distinctCount = 0;
let lastDroppedId = null;
let lastDroppedFirstSeenAt = null;

function malformedReorgCounter() {
    return getRegistry().counter({
        name: METRIC_NAME,
        help: 'Distinct malformed decoder REORG events dropped since process start'
    });
}

// Record one dropped decoder event without allowing observation failures into indexing.
function recordMalformedReorgDrop(eventId, now) {
    try {
        const id = Number(eventId);
        if (!Number.isSafeInteger(id)) return false;
        if (firstSeenById.has(id)) {
            lastDroppedId = id;
            lastDroppedFirstSeenAt = firstSeenById.get(id);
            return false;
        }
        const firstSeenAt = now === undefined ? Date.now() : Number(now);
        if (firstSeenById.size >= MAX_RETAINED_IDS)
            firstSeenById.delete(firstSeenById.keys().next().value);
        firstSeenById.set(id, Number.isFinite(firstSeenAt) ? firstSeenAt : Date.now());
        distinctCount += 1;
        lastDroppedId = id;
        lastDroppedFirstSeenAt = firstSeenById.get(id);
        try { malformedReorgCounter().inc(); }
        catch (_) { /* Keep metric failures out of the decoder read path. */ }
        return true;
    } catch (_) {
        return false;
    }
}

// Return a detached process snapshot for health reporting.
function snapshot() {
    return {
        malformedReorgEventsDropped: distinctCount,
        lastMalformedReorgEventId: lastDroppedId,
        lastMalformedReorgEventFirstSeenAt: lastDroppedFirstSeenAt
    };
}

// Reset process state between isolated unit cases.
function resetForTests() {
    firstSeenById.clear();
    distinctCount = 0;
    lastDroppedId = null;
    lastDroppedFirstSeenAt = null;
}

module.exports = { recordMalformedReorgDrop, snapshot, resetForTests };
