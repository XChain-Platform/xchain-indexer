// Copyright (c) 2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later
// Vendor byte-identically into xchain-explorer with bin/sync-hub-mirror-client.sh.

'use strict';

const { getLogger } = require('../../../observability/index.js');
const HEIGHT_WAIT_REPORT_MS = 15 * 60 * 1000;

// Time each unsatisfied table independently of progress in other tables.
function noteHeightWait(sync, key) {
    if (!sync._heightWaits) sync._heightWaits = {};
    if (!sync._heightWaits[key])
        sync._heightWaits[key] = { since: Date.now(), reportedAt: null };
}

function clearHeightWait(sync, key) {
    if (sync._heightWaits) delete sync._heightWaits[key];
}

// Expose the current position and continuous wait, including absent heights.
function heightWaitStatus(sync, now = Date.now()) {
    const waits = {};
    for (const [key, wait] of Object.entries(sync._heightWaits || {})) {
        if (!Object.prototype.hasOwnProperty.call(sync._heightShortfalls, key)) continue;
        const split = key.lastIndexOf('|');
        waits[key] = {
            height: sync.publishedHeight(key.slice(0, split), key.slice(split + 1)),
            target: sync._heightShortfalls[key],
            waitingMs: Math.max(0, now - wait.since)
        };
    }
    return waits;
}

// Report prolonged waits on the existing watchdog, once per interval.
function reportHeightWaits(sync, now) {
    for (const [key, status] of Object.entries(heightWaitStatus(sync, now))) {
        const wait = sync._heightWaits[key];
        if (status.waitingMs < HEIGHT_WAIT_REPORT_MS) continue;
        if (wait.reportedAt !== null && now - wait.reportedAt < HEIGHT_WAIT_REPORT_MS) continue;
        wait.reportedAt = now;
        getLogger().warn('HubDbSync: height watermark short for ' + key +
            ' at ' + (status.height === null ? 'none' : status.height) +
            ', needs ' + status.target + ', waiting ' + Math.floor(status.waitingMs / 1000) + 's');
    }
}

module.exports = { noteHeightWait, clearHeightWait, heightWaitStatus, reportHeightWaits };
