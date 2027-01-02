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
 * XChain Indexer - Hub DB Sync Client: lifecycle
 *
 * Starting and stopping the mirror, the bootstrap of every table and the verdict
 * that certifies a full drain, the status snapshot, forced resyncs, reconnects
 * and the polling fallback.
 *
 * Part of the hub-mirror client (src/hub/hub_db_sync.js), which installs the
 * methods here onto HubDbSync.prototype. Vendored byte-identical into
 * xchain-explorer by bin/sync-hub-mirror-client.sh: edit the xchain-indexer copy.
 *
 ********************************************************************/

// One logger for the whole service (CODE-STYLE.md, Logging). The accessor is read per
// call, so it resolves exactly when console did and falls through to console before the
// shim is installed. The explorer's vendored copy reaches the same path because it
// carries the hub-canonical observability shim at src/observability/.
const { getLogger } = require('../../observability/index.js');
const { CROSS_CHAIN_TABLES, HUB_STATE_TABLES, ROOT_ARCHIVE_TABLES, HEIGHT_MIRROR_TABLES,
        AUTO_INCREMENT_ID_TABLES } = require('./mirror_tables.js');
const { WebSocket } = require('./transport.js');
const failover = require('./failover/triggers.js');
const { heightWaitStatus } = require('./liveness/height_waits.js');

const SAME_HUB_RECONNECT_DELAY_MS = 5000;
const FAILOVER_RECONNECT_DELAY_MS = 0;

module.exports = {

    // Start: open WebSocket and await the hub's ready acknowledgement (confirming
    // the subscription is registered), then bootstrap from REST snapshots. This
    // order ensures no rows can be broadcast between the snapshot response and our
    // subscription becoming active. Rows that arrive via the stream during the
    // bootstrap window are harmless duplicates (applyRow uses INSERT IGNORE).
    async start() {
        if (!this.enabled) {
            getLogger().info('HubDbSync: disabled (no hub URL or no local hub DB connection)');
            return;
        }
        await this.assertAutoIncrementMirrorIds();
        this.running = true;
        // Armed from the start, but inert until the watermark has advanced at least once:
        // a cold start that never drains is the block loop's hold ceiling to bound, not
        // this detector's, and exiting during a first drain would only restart-loop.
        this.startStallDetector();

        if (WebSocket) {
            // Subscribe first so no row is missed between the REST snapshot and
            // when the hub registers us as a subscriber.
            try {
                await this.connectWebSocket();
            } catch (err) {
                getLogger().warn('HubDbSync: WebSocket not ready before bootstrap:', err);
                // Continue: bootstrap still runs; scheduleReconnect is already queued
            }
        } else {
            getLogger().warn('HubDbSync: ws package not available, falling back to periodic polling');
            this.captureConnectionAddress();
            // Select the poll fallback BEFORE the first bootstrap so even that initial
            // drain fails closed (does not certify the watermark); see bootstrapAll (#2476).
            this._pollMode = true;
        }

        // Bootstrap each tracked table after the subscription is confirmed active. Guarded
        // like every other bootstrapAll caller: a throw must not leave poll mode without
        // its loop, or WS mode without its bootstrap retry.
        try {
            await this.bootstrapAll();
        } catch (err) {
            getLogger().warn('HubDbSync: initial bootstrap failed: ' + (err && err.message));
            // Poll mode needs no retry here: the poll loop below re-runs bootstrapAll.
            if (WebSocket && this.running && !this._bootstrapDrained) this.scheduleBootstrapRetry();
        }

        if (!WebSocket) {
            this.startPolling();
        }
    },

    // Id-less content-keyed writes require the local surrogate key to allocate itself.
    // Refuse startup before opening the stream if any legacy mirror schema cannot do so.
    async assertAutoIncrementMirrorIds() {
        let invalid = [];
        for (let table of AUTO_INCREMENT_ID_TABLES) {
            let rows = await this.hubDb.doQuery("SHOW COLUMNS FROM " + table + " WHERE Field = 'id'");
            let id = Array.isArray(rows) ? rows[0] : null;
            if (!id || !/auto_increment/i.test(String(id.Extra || ''))) invalid.push(table);
        }
        if (invalid.length > 0)
            throw new Error('HubDbSync: mirror startup refused: id must be AUTO_INCREMENT on ' + invalid.join(', '));
    },

    // Bootstrap every mirrored table. When ALL of them fully drain (each REST
    // snapshot returned fewer rows than its page limit and applied cleanly),
    // the mirror provably holds everything the hub had at the OLDEST of the
    // per-table response watermarks, then advance the stream watermark to it and
    // open the heartbeat gate.
    //
    // A partial drain leaves the gate closed and SCHEDULES A RETRY. The retry is
    // load-bearing in WS mode: there is no poll loop while the socket is healthy,
    // so without it one failed table freezes the watermark at 0 until a reconnect,
    // which a stable connection never makes.
    //
    // A call that finds a pass running is never dropped: it is recorded, and a pass that
    // ends partial with one recorded runs again at once. A socket whose ready frame lands
    // mid-pass (a retry pass that started with no socket open) re-marks the tables it owes
    // a re-page without any epoch change, so the running pass cannot settle them; its own
    // re-run is what drains them on the new connection, not the slow retry.
    async bootstrapAll() {
        if (this._bootstrapping) {                           // reconnect + retry timer may overlap
            this._bootstrapRerunRequested = true;
            return;
        }
        if (failover.uncaughtUpBlocks(this)) return failover.rejectUncaughtUpReadyFrame(this);
        this._bootstrapping = true;
        this.pauseWatermarkStall('bootstrap');
        try {
            let undrained;
            for (;;) {
                this._bootstrapRerunRequested = false;
                this._bootstrapLastProgressAt = Date.now();
                this._bootstrapPassTicks = Number(this._bootstrapProgressTicks) || 0;   // see driveResync
                undrained = await this.bootstrapPass();
                if (undrained === null || !this._bootstrapRerunRequested || !this.running) break;
                // The recorded call would have met this gate first; meet it on its behalf.
                if (failover.uncaughtUpBlocks(this)) {
                    failover.rejectUncaughtUpReadyFrame(this);
                    break;
                }
            }
            if (undrained !== null && this.running) this.scheduleBootstrapRetry(undrained);
        } finally {
            this._bootstrapping = false;
            this._bootstrapLastProgressAt = null;
            this._bootstrapPassTicks = null;
            this.resumeWatermarkStall('bootstrap');
        }
    },

    // One drain of every table and its verdict: null when nothing is left to retry (the
    // pass certified, or the certification boundary refused it), else what held the gate.
    async bootstrapPass() {
        const drainEpoch = this._wsEpoch;
        const selectorRevision = this._selectorRevision;
        this._pendingBootstrapHeights = null;
        let drained = await this.drainEveryTable();
        // A disconnect leaves a delivery gap that only the replacement
        // connection's own drain can close. Results started on the prior
        // connection cannot certify its replacement.
        const sameConnection = this._wsEpoch === drainEpoch &&
            this._selectorRevision === selectorRevision;
        if (drained.allDrained && drained.marks.length > 0 && sameConnection) {
            this.certifyFullDrain(drained.marks, drainEpoch);
            return null;
        }
        return sameConnection ? drained.undrained : ['the hub connection changed'];
    },

    // Drain every mirrored table once, in the order below, and report the per-table
    // watermarks of the ones that drained in full (a table still owed its re-page did not).
    // price_snapshots bootstraps LAST so EVERY per-block barrier that gates block
    // processing (oracle, cross-chain match, cross-chain call, capability snapshot)
    // arms its empty-mirror fast path before the one heavy table drains. Each needs its
    // OWN <x>Bootstrapped flag, so behind a multi-minute price_snapshots drain a
    // cold-start indexer at tip defers every block 60s on the FIRST unarmed barrier.
    // The BTC-only price barrier (waitForPriceSyncHeight) runs first in the block loop,
    // so draining price_snapshots last makes BTC wait ONCE rather than twice.
    // Consensus-neutral: the global stream watermark still advances only after ALL
    // tables drain, independent of order.
    async drainEveryTable() {
        let marks = [];
        let undrained = [];                // what held the gate this pass, named on the retry line
        let connectionEpoch = this._wsEpoch;
        let selectorRevision = this._selectorRevision;
        for (let table of ['oracle_prices'].concat(CROSS_CHAIN_TABLES, HUB_STATE_TABLES,
                                                   ROOT_ARCHIVE_TABLES,
                                                   HEIGHT_MIRROR_TABLES, ['price_snapshots'])) {
            if(connectionEpoch !== this._wsEpoch || selectorRevision !== this._selectorRevision){
                undrained.push('the hub connection changed');
                break;
            }
            // An optional table the hub does not offer is neither drained nor waited on.
            if (!this.mirrorTableActive(table)) continue;
            try {
                let mark = await this.bootstrapTable(table);
                if (mark === null) {
                    undrained.push(table);
                    if(connectionEpoch !== this._wsEpoch || selectorRevision !== this._selectorRevision) break;
                }
                else {
                    marks.push(mark);
                    this._bootstrapLastProgressAt = Date.now();
                }
            } catch (err) {
                if (this.withdrawOptionalTable(table, err)) continue;
                undrained.push(table);
                getLogger().warn('HubDbSync: ' + table + ' bootstrap failed:', err);
            }
        }
        if (undrained.length === 0) undrained = this.repageOwedTables().map(t => t + ' (re-page owed)');
        return { marks: marks, allDrained: undrained.length === 0, undrained: undrained };
    },

    // Every table drained in full: open the heartbeat gate and advance the stream
    // watermark to the oldest per-table mark, unless this mirror is in poll mode.
    certifyFullDrain(marks, drainEpoch) {
        // Keep the epoch check at the certification boundary as well as at the
        // bootstrap caller. No alternate caller may open the gate with a drain whose socket
        // closed, or while a table is owed the re-page that runs its reconciliation passes.
        if (this._wsEpoch !== drainEpoch || failover.uncaughtUpBlocks(this) || this.repageOwedTables().length > 0) return false;
        this._bootstrapDrained = true;
        // The one line that marks the gated routes open; without it an operator cannot tell
        // a finished drain from a silent one.
        getLogger().info('HubDbSync: bootstrap drained: ' + marks.length + ' table(s) complete, oldest table mark ' +
            Math.min.apply(null, marks) + (this._pollMode ? ' (poll mode, watermark frozen)' : '') +
            '; the mirror is serving');
        this._failoverPendingDrain = false;
        // A clean full drain proves the hub's schema_version matched (a mismatch parks the
        // bootstrap). A live schema refusal also owes every table a re-page (handleRowEvent),
        // and all of them ran after it, so the refused rows are applied: re-open the watermark gate.
        this._schemaMismatchSeen = false;
        // Same reasoning for the apply-failure latch: a clean full drain re-wrote
        // every table from the hub, so whatever a live apply failed to write is
        // present again and the gate may re-open.
        this._applyFailureSeen = false;
        if (this._pollMode) {
            // Poll-mode fail-closed (#2476): the REST snapshot endpoints are
            // append-only, so a poll cycle observes new-id INSERTs but can NEVER
            // receive an in-place upsert (skipped->finalized, anchor stamp,
            // generation bump) or a row:deleted retraction the way the WS stream
            // does. Advancing the watermark here would certify the mirror as
            // live-complete through min(marks) and let the watermark-escape paths
            // in the settlement barriers open over data that can be silently
            // stale, forking the ledger. Freeze the watermark and warn every
            // cycle instead; the barriers fall back to their content paths and
            // DEFER rather than certify. Mirroring itself still ran above.
            getLogger().warn('HubDbSync: poll-mode mirror: watermark frozen, WS unavailable, ' +
                'upserts/retractions cannot be received; settlement barriers will not certify');
        } else {
            // Install the height map from whichever carrier served one this drain,
            // preferring the snapshot pages over the ready frame because they are the
            // later statement. Neither means CLEAR, the fail-closed direction: a hub
            // that publishes no heights cannot certify a re-keyed barrier.
            this.noteHeights(this._pendingBootstrapHeights || this._readyHeights);
            this.advanceWatermark(Math.min.apply(null, marks));
        }
        if (this._hubListRefresher && this._hubListRefreshEpoch !== drainEpoch) {
            this._hubListRefreshEpoch = drainEpoch;
            this._hubListRefreshPromise = this._hubListRefresher.refresh();
        }
        return true;
    },

    // A partial drain leaves the gate closed and retries after one poll interval, naming what held it.
    scheduleBootstrapRetry(undrained) {
        let held = (Array.isArray(undrained) && undrained.length > 0) ? '; not drained: ' + undrained.join(', ') : '';
        getLogger().warn('HubDbSync: bootstrap partial, retrying in ' + this.pollIntervalMs + 'ms (heartbeat gate stays closed' + held + ')');
        // One pending retry at a time, tracked so stop() can cancel it; the pending one
        // re-runs every table, so a second would only double the cadence.
        if (this._bootstrapRetryTimer != null) return;
        const retryTimer = setTimeout(() => {
            if (this._bootstrapRetryTimer !== retryTimer) return;
            this._bootstrapRetryTimer = null;
            if (!this.running || this._bootstrapDrained) return;
            // A throw inside bootstrapAll never reaches its own retry, so re-arm here on
            // the error path only (a finally would double-arm after a normal partial drain).
            this.bootstrapAll().catch(err => {
                getLogger().warn('HubDbSync: bootstrap retry failed: ' + (err && err.message));
                if (this.running && !this._bootstrapDrained) this.scheduleBootstrapRetry();
            });
        }, this.pollIntervalMs);
        this._bootstrapRetryTimer = retryTimer;
    },

    stop() {
        this.running = false;
        this.stopStallDetector();
        if (this._reconnectTimer != null) {
            clearTimeout(this._reconnectTimer);
            this._reconnectTimer = null;
        }
        // Cancel the poll chain and the bootstrap retry, so a start() on this same
        // instance cannot resume an old chain beside its new one.
        if (this._pollTimer != null) {
            clearTimeout(this._pollTimer);
            this._pollTimer = null;
        }
        this._pollChain = null;
        if (this._bootstrapRetryTimer != null) {
            clearTimeout(this._bootstrapRetryTimer);
            this._bootstrapRetryTimer = null;
        }
        if (this.ws) {
            try { this.ws.close(); } catch (e) { /* ignore */ }
            this.ws = null;
        }
    },
    // Read-only status snapshot for /status. Disabled reports configured:false.
    mirrorStatus() {
        let selectorStatus = this.selector && typeof this.selector.status === 'function'
            ? this.selector.status() : null;
        let followedAddress = this.hubUrl || (selectorStatus ? selectorStatus.current : null);
        let candidates = selectorStatus && Array.isArray(selectorStatus.candidates)
            ? selectorStatus.candidates.slice() : (followedAddress ? [followedAddress] : []);
        let moveStatus = this._movePolicy.status();
        if (!this.enabled) {
            return { configured: false, connected: false, bootstrapped: false, streamWatermark: null, followedAddress: followedAddress,
                     candidates: candidates, lastMoveAt: moveStatus.lastMoveAt,
                     moveReason: moveStatus.moveReason, moveCount: moveStatus.moveCount, tables: {}, heights: {} };
        }
        let tables = {};
        // Report HUB_STATE_TABLES under the global streamWatermark, not a per-table scalar:
        // a summary, not each member's gate (see HUB_STATE_TABLES in mirror_tables.js, §4.2).
        for (let table of HUB_STATE_TABLES) tables[table] = this.streamWatermark;
        // Height-gated tables have no honest scalar seconds value. Their per-chain
        // positions are exposed by the heights map below.
        for (let table of HEIGHT_MIRROR_TABLES) tables[table] = null;
        tables.oracle_prices       = this.oracleSyncTimestamp;
        tables.cross_chain_matches = this.matchSyncTimestamp;
        tables.cross_chain_calls   = this.callSyncTimestamp;
        // capability_snapshots satisfaction is a live per-block query, never a
        // cached scalar (snapshotSyncSatisfied); nothing in-memory to report.
        tables.capability_snapshots = null;
        tables.price_snapshots      = this.priceSyncMaxTimestamp;
        tables.bridge_transfers     = this.bridgeSyncTimestamp;
        tables.policy_snapshots     = this.policySyncTimestamp;
        tables.list_snapshots       = null;
        return {
            configured: true,
            connected: !!this.ws,
            bootstrapped: this._bootstrapDrained,
            streamWatermark: this.streamWatermark,
            followedAddress: followedAddress,
            candidates: candidates,
            lastMoveAt: moveStatus.lastMoveAt, moveReason: moveStatus.moveReason, moveCount: moveStatus.moveCount,
            // The stall detector's two inputs, surfaced so an operator can read the
            // "hub ahead, mirror frozen" gap off /status instead of inferring it from
            // deferral logs. null age means the mirror has not certified anything yet.
            hubTipTs: this._hubTipTs,
            watermarkFrozenMs: (this._lastWatermarkAdvanceAt == null)
                ? null : (Date.now() - this._lastWatermarkAdvanceAt),
            tables: tables,
            // The per-table per-chain height watermark, beside the seconds one. Additive,
            // node-local and hashed by nothing: it exists so an operator can read "the hub's
            // heights map for my chain stopped at H while I need B - margin" off /status
            // instead of inferring it from deferral logs.
            heights: this.heightWatermarks,
            // The comparisons that came up short, and how long the map has been quiet. Null
            // age means no heights map has ever been installed, which is a cold start on this
            // axis rather than a stall.
            heightShortfalls: Object.assign({}, this._heightShortfalls),
            heightWaits: heightWaitStatus(this),
            heightsFrozenMs: (this._heightsLastAdvanceAt == null)
                ? null : (Date.now() - this._heightsLastAdvanceAt),
            attestationCopyFailures: this._attestationCopies ? this._attestationCopies.failures : 0   // apply/attestation_copies.js
        };
    },
    // Force a rate-limited subscribe-then-bootstrap cycle without opening a barrier.
    requestResync(reason) {
        if (!this.enabled || !this.running) return false;
        if (!Number.isFinite(this.barrierHoldCeilingMs) || this.barrierHoldCeilingMs <= 0) return false;
        const now = Date.now();
        if (this.bootstrapPageSpared(now)) return false;     // a slow page, inside its age cap
        if (this._bootstrapping && Number.isFinite(this._bootstrapLastProgressAt) &&
            (now - this._bootstrapLastProgressAt) < this.barrierHoldCeilingMs) return false;
        if (this._lastResyncRequestAt && (now - this._lastResyncRequestAt) < this.barrierHoldCeilingMs) return false;
        this._lastResyncRequestAt = now;
        return this.driveResync(reason);
    },

    // The resync itself, without the hold-ceiling throttle above. Split out because the
    // watermark-stall detector has to be able to spend its ONE remedy on its own
    // schedule: sharing requestResync's rate limiter would let an unrelated block-loop
    // resync minutes earlier swallow the stage-1 attempt whose outcome stage 2 then
    // measures, and the detector would exit having never actually retried.
    driveResync(reason) {
        this.forcedResyncCount++;
        getLogger().warn('HubDbSync: forcing a mirror resync (' + String(reason || 'barrier hold ceiling reached') + ')');
        // A bootstrap whose pass moved the progress counter was draining, so the price
        // re-page floor it would restart from is kept rather than paged again from id 0.
        const drainProgressed = this._bootstrapping === true && Number.isFinite(this._bootstrapPassTicks) &&
            (Number(this._bootstrapProgressTicks) || 0) > this._bootstrapPassTicks;
        this.forgetPositionsForResync(drainProgressed);
        if (this.ws) {
            // terminate() over close(): a half-open socket may never complete a closing
            // handshake, and the 'close' handler runs either way to schedule the reconnect.
            try {
                if (typeof this.ws.terminate === 'function') this.ws.terminate();
                else if (typeof this.ws.close === 'function') this.ws.close();
            } catch (err) {
                getLogger().warn('HubDbSync: forced resync could not terminate the socket: ' + (err && err.message));
            }
            return true;
        }
        // No live socket: poll mode, or a reconnect already pending. Re-drive the
        // bootstrap directly so a stuck poll-mode mirror still gets a fresh pull.
        Promise.resolve()
            .then(() => this.bootstrapAll())
            .catch(err => getLogger().warn('HubDbSync: forced resync bootstrap failed: ' + (err && err.message)));
        return true;
    },

    moveHub(reason) { return failover.moveHub(this, reason); },

    noteConnectFailure() { return failover.noteConnectFailure(this); },

    noteConnected() { failover.noteConnected(this); },

    stallFailoverAction() { return failover.stallFailoverAction(this); },

    scheduleReconnect(afterFailover) {
        if (!this.running) return;
        if (this._reconnectTimer != null) {
            if (afterFailover !== true) return;
            clearTimeout(this._reconnectTimer);
        }
        const delayMs = afterFailover === true
            ? FAILOVER_RECONNECT_DELAY_MS : SAME_HUB_RECONNECT_DELAY_MS;
        const reconnectTimer = setTimeout(async () => {
            if (this._reconnectTimer !== reconnectTimer) return;
            this._reconnectTimer = null;
            if (!this.running) return;

            try {
                await this.connectWebSocket();
            } catch (err) {
                if (this.noteConnectFailure()) {
                    this._hubUrlEpoch = null;
                    this.scheduleReconnect(true);
                }
                return;
            }
            // The socket is up, so a failure here re-arms the bootstrap retry, never a
            // reconnect; unguarded, it escaped as an unhandled rejection and ended the chain.
            try {
                this.noteConnected();
                await this.refreshAllSyncHeights();
                await this.bootstrapAll();
            } catch (err) {
                getLogger().warn('HubDbSync: post-reconnect bootstrap failed: ' + (err && err.message));
                if (this.running && !this._bootstrapDrained) this.scheduleBootstrapRetry();
            }
        }, delayMs);
        this._reconnectTimer = reconnectTimer;
    },

    // Polling fallback when ws is not available. Poll-mode mirrors do NOT get the
    // same liveness semantics as the WS heartbeat (#2476): the REST snapshot
    // endpoints are append-only, so a poll cycle can observe new-id INSERTs but can
    // never receive an in-place upsert or a row:deleted retraction. bootstrapAll
    // therefore refuses to advance the stream watermark while _pollMode is set, so
    // the settlement barriers fail closed (defer) rather than certify against a
    // mirror that may be silently stale. Bootstrapping/mirroring still runs each cycle.
    startPolling() {
        // One chain per start: the chain token lets stop() retire a poll still awaiting
        // bootstrapAll, so it cannot re-arm beside a newer chain.
        if (this._pollChain) return;
        const chain = {};
        this._pollChain = chain;
        let poll = async () => {
            if (!this.running || this._pollChain !== chain) return;
            this._pollTimer = null;
            try {
                await this.bootstrapAll();
            } catch (err) {
                getLogger().warn('HubDbSync: poll error:', err);
            }
            if (this.running && this._pollChain === chain) this._pollTimer = setTimeout(poll, this.pollIntervalMs);
        };
        this._pollTimer = setTimeout(poll, this.pollIntervalMs);
    },

};
