// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

const { getLogger } = require('../../observability/index.js');
const hubPushDb = require('../../db/hub_pushes/index.js');

class RetryPolicy {

    constructor(queue){
        this.queue = queue;
        this.addressHoldUntilMs = new Map();
    }

    // Cap the hub's Retry-After at maxBackoffMs so a memory-only hold taken from an
    // oversized or epoch-style header cannot park delivery until restart.
    retryWaitMs(err){
        let askedMs = Number.isFinite(err && err.retryAfterMs) && err.retryAfterMs > 0
            ? err.retryAfterMs : 60000;
        return { askedMs, waitMs: Math.min(askedMs, this.queue.maxBackoffMs) };
    }

    // Report the hold deadline for one fan-out address, or 0 once it has passed, so a
    // throttling hub is skipped only for its own Retry-After and then tried again.
    addressHeldUntil(address){
        let until = this.addressHoldUntilMs.get(address) || 0;
        if(until > Date.now()) return until;
        this.addressHoldUntilMs.delete(address);
        return 0;
    }

    // Hold only the address that answered 429, so one throttling or hostile candidate
    // cannot stop delivery to the other hubs or to later rows.
    holdAddress(address, row, err){
        let { waitMs } = this.retryWaitMs(err);
        let until = Date.now() + waitMs;
        this.addressHoldUntilMs.set(address, until);
        getLogger().warn('HubPushQueue: hub ' + address + ' rate-limited ' + row.push_type +
            ' row ' + row.id + '; holding this address ' + Math.round(waitMs / 1000) + 's');
        return until;
    }

    rowBackoffMs(row){
        let attempts = Number(row.attempts) || 0;
        return Math.min(this.queue.baseBackoffMs *
            Math.pow(2, Math.min(Math.max(attempts, 1), 31) - 1), this.queue.maxBackoffMs);
    }

    // Stamp a row that waits only on held addresses so the due predicate keeps it out of
    // the immediate continuation chain. The row comes due at the hold end or one normal
    // interval later, whichever is later. Attempts are untouched.
    async deferRow(row, heldUntilMs){
        let now = Date.now();
        let dueAtMs = Math.max(heldUntilMs, now + this.queue.intervalMs);
        let offsetMs = dueAtMs - now - this.rowBackoffMs(row);
        let delaySeconds = Math.ceil(offsetMs / 1000);
        let db = this.queue.indexerDb;
        if(typeof db.deferHubPush === 'function') return db.deferHubPush(row.id, delaySeconds);
        return hubPushDb.deferHubPush.call(db, row.id, delaySeconds);
    }

    // Keep non-rederivable push types pending until the hub accepts or rejects them.
    isDurable(pushType){
        return typeof pushType === 'string' &&
            (pushType.endsWith('_retraction') || pushType === 'oracle_price' ||
             pushType === 'price_batch' || pushType === 'attest_batch');
    }

    // Classify and record one failed delivery attempt. A single-hub 429 holds the WHOLE queue, capped at maxBackoffMs so a memory-only
    // hold taken from an oversized or epoch-style header cannot park every row type until restart (the hub never judged the
    // payload, so nothing is charged an attempt); otherwise the row is persisted against either a finite cap (re-derivable
    // pushes) or no cap at all (see isHubPushDurable's comment for why each push_type takes its cap).
    async recordFailure(row, err, attemptNo){
        let msg = String((err && err.message) || err).slice(0, 480);
        // A 429 is not a delivery attempt, it is the hub declining to look. Record
        // NOTHING: charging an attempt would inflate this row's exponential backoff
        // (and, for the capped `price_round` type, walk it toward 'failed') on the
        // strength of a verdict the hub never rendered on the payload. Leaving
        // attempts and last_attempted_at untouched keeps the row due the instant the
        // hold clears, which is what turns a chain-only price replay against a REMOTE
        // hub from a stall into a slow, converging drain. A hub on the
        // node's own host or private network never gets here at all: it exempts those
        // callers from the per-IP cap (HUB_RATE_LIMIT_EXEMPT_LOCAL).
        if(err && err.rateLimited){
            let { askedMs, waitMs } = this.retryWaitMs(err);
            this.queue._throttledUntilMs = Date.now() + waitMs;
            getLogger().warn('HubPushQueue: hub rate-limited ' + row.push_type + ' row ' + row.id +
                '; holding the queue ' + Math.round(waitMs / 1000) + 's' +
                (waitMs < askedMs ? ', clamped from ' + Math.round(askedMs / 1000) + 's' : '') +
                ' (' + msg + ')');
            return;
        }
        let durable = this.isDurable(row.push_type);
        let cap = durable ? Number.MAX_SAFE_INTEGER : this.queue.maxAttempts;
        await this.queue.indexerDb.recordHubPushAttempt(row.id, msg, cap);
        getLogger().warn('HubPushQueue: push failed for row ' + row.id +
            ' (attempt ' + attemptNo + (durable ? '' : '/' + this.queue.maxAttempts) + '): ' + msg);
    }
}

module.exports = RetryPolicy;
