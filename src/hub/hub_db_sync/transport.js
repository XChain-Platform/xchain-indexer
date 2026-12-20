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
 * XChain Indexer - Hub DB Sync Client: transport
 *
 * The WebSocket subscription (connect, the ready handshake, frame routing and
 * the close path) and the deadline-bounded JSON GET every snapshot fetch uses.
 *
 * Part of the hub-mirror client (src/hub/hub_db_sync.js), which installs the
 * methods here onto HubDbSync.prototype. Vendored byte-identical into
 * xchain-explorer by bin/sync-hub-mirror-client.sh: edit the xchain-indexer copy.
 *
 ********************************************************************/

const http   = require('http');
const https  = require('https');
const url    = require('url');
const { getLogger } = require('../../observability/index.js');
const { sanitizeHeights } = require('./watermark_config.js');
const { REPAGE_PER_CONNECTION_TABLES, OPTIONAL_MIRROR_TABLES } = require('./mirror_tables.js');
const { sendHubRequest } = require('../hub_client/request.js');

let WebSocket = null;
try {
    WebSocket = require('ws');
} catch (e) {
    // ws is optional; if not installed, live updates are disabled but bootstrap still works
}

// A 429's Retry-After in ms: delta-seconds or an HTTP-date, null when absent or unreadable.
function retryAfterHeaderMs(header) {
    let value = Array.isArray(header) ? header[0] : header;
    if (typeof value !== 'string' || value.trim() === '') return null;
    let seconds = Number(value);
    if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : null;
    let at = Date.parse(value);
    return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

const transportMethods = {

    mirrorApiKey() {
        if (this.feedApiKey) return this.feedApiKey;
        if (!this.apiKey) return '';
        if (!this.selector) return this.apiKey;
        if (typeof this.selector.isTrusted === 'function')
            return this.selector.isTrusted(this.hubUrl) ? this.apiKey : '';
        let status = typeof this.selector.status === 'function'
            ? this.selector.status() : this.selector;
        if (!status || status.pinned === true) return this.apiKey;
        return Array.isArray(status.trusted) && status.trusted.includes(this.hubUrl)
            ? this.apiKey : '';
    },

    fetchHubList() {
        let apiKey = this.mirrorApiKey();
        return sendHubRequest(this.hubUrl, 'gethubs', {}, apiKey, this.httpDeadlineMs);
    },

    // Open the WebSocket subscription for live row updates. Returns a Promise that
    // resolves once the hub sends a 'ready' acknowledgement confirming the subscription
    // is registered server-side. start() awaits this before running the REST bootstrap,
    // eliminating the race where rows inserted between the REST response and the upgrade
    // complete were silently dropped. After ready, the connection stays open and
    // processes live events. Rejects if the socket closes before ready is received.
    connectWebSocket() {
        return new Promise((resolve, reject) => {
            if (!WebSocket || !this.running) {
                return reject(new Error('WebSocket unavailable or sync stopped'));
            }
            this.captureConnectionAddress();
            let parsed = url.parse(this.hubUrl);
            let wsScheme = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
            // Names the optional tables this client can apply; a hub that predates them
            // ignores the query and lists none in its ready frame.
            let wsUrl = wsScheme + '//' + parsed.host + '/hub-db/subscribe?optional=' + OPTIONAL_MIRROR_TABLES.join(',');

            let headers = {};
            let apiKey = this.mirrorApiKey();
            if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey;
            let handshakeTimeout = Number.isFinite(this.watermarkTimeoutMs) && this.watermarkTimeoutMs > 0
                ? this.watermarkTimeoutMs : 30000;

            let ws;
            try {
                ws = new WebSocket(wsUrl, { headers: headers, handshakeTimeout: handshakeTimeout });
            } catch (e) {
                getLogger().warn('HubDbSync: WebSocket connect failed:', e);
                this.scheduleReconnect();
                return reject(e);
            }
            this.ws = ws;

            // Resolved once either ready or an error fires; prevents double-settle
            let settled = false;
            const settle = (fn, val) => {
                if (settled) return;
                settled = true;
                fn(val);
            };

            ws.on('open', () => {
                getLogger().info('HubDbSync: WebSocket connected to ' + wsUrl);
                this.startWatchdog(ws);
            });

            ws.on('message', (data) => this.onSocketFrame(ws, data, (event) => settle(resolve, event)));

            ws.on('close', (code) => {
                // Every resync close requires a full re-page so in-place updates below
                // the stored cursor are redelivered, including price landing's batch_block_time stamp.
                if (code === 1012) this._lastHubInstanceId = null;
                this.resetOnSocketClose();
                settle(reject, new Error('WebSocket closed before ready'));
                this.scheduleReconnect();
            });

            ws.on('error', (err) => {
                getLogger().warn('HubDbSync: WebSocket error: ' + err.message);
                // close fires after error and will call scheduleReconnect
                settle(reject, err);
            });
        });
    },

    // One inbound frame: stamp liveness, parse, resolve the connect on the ready frame,
    // and serialize everything else through the message chain. `onReady` is the connect
    // promise's settle, handed in so the ready frame can resolve it without this method
    // holding the promise.
    onSocketFrame(ws, data, onReady) {
        if (ws !== this.ws) return;
        // Liveness stamp at frame ARRIVAL (#2477). The watchdog measures
        // TRANSPORT liveness, so stamp on ANY inbound frame here, BEFORE the
        // frame is enqueued to _msgChain. Stamping inside the chain instead (behind
        // awaited row applies) measured PROCESSING: a row-apply backlog longer than
        // watermarkTimeoutMs would terminate a healthy socket and force a
        // re-bootstrap, a self-reinforcing loop. The hub emits a watermark at least
        // every interval, so any frame arriving is sufficient proof of liveness;
        // watermark ADVANCEMENT stays serialized behind row applies in _msgChain.
        this._lastHeartbeatAt = Date.now();
        let event;
        try {
            event = JSON.parse(data.toString());
        } catch (err) {
            getLogger().warn('HubDbSync: failed to parse WebSocket message:', err);
            return;
        }

        // ready frames are synchronous (no DB I/O) and must resolve the
        // outer Promise immediately, so they bypass the serialization chain.
        if (event.type === 'ready') {
            this.adoptReadyFrame(ws, event);
            onReady(event);
            return;
        }
        this.enqueueStreamFrame(event, this._wsEpoch, this._selectorRevision);
    },

    // The hub has registered our subscription: take what the ready frame carries.
    adoptReadyFrame(ws, event) {
        this.resumeWatermarkStall('disconnected');
        this._readyCaughtUp = event.caught_up !== false;
        this._readyCaughtUpHandled = false;
        // A position may cross a connection boundary only when the hub explicitly
        // identifies the same database instance. Older hubs omit the field and therefore
        // re-page from zero on every reconnect.
        let instanceId = (typeof event.hub_instance_id === 'string' && event.hub_instance_id !== '')
            ? event.hub_instance_id : null;
        // A ready frame naming a replacement database instance invalidates even an
        // in-flight drain on this socket. Advancing the revision makes every drain and
        // table certificate opened under the prior instance fail its boundary checks.
        if (this._lastHubInstanceId !== null && instanceId !== this._lastHubInstanceId) {
            this._selectorRevision++;
            this._bootstrapDrained = false;
            this.heightWatermarks = {};
        }
        if (instanceId === null || instanceId !== this._lastHubInstanceId) {
            this._drainPositions = Object.create(null);
            this._priceRepageFloor = null;
        }
        this._lastHubInstanceId = instanceId;
        // A kept position covers appends only. Rows the hub changed in place or deleted while
        // no socket was open sit below it, so the tables with such producers re-page from zero
        // on every connection, which also runs their reconciliation passes.
        this.markRepageOwed(REPAGE_PER_CONNECTION_TABLES);
        this.noteOptionalTablesOffered(event);

        // Hub has registered our subscription. Capture hub-side max IDs
        // (included by HubDbBroadcaster for gap detection after bootstrap).
        if (event.max_ids && typeof event.max_ids === 'object') {
            this._readyMaxIds = event.max_ids;
        } else this._readyMaxIds = undefined;
        // Self-size the heartbeat watchdog from the hub's ACTUAL cadence when
        // advertised (watermark_interval_ms), so the client timeout > hub
        // interval invariant holds without a matching env knob on every
        // consumer. Re-arm the watchdog (already started on 'open' with the
        // env-seeded cadence) only when a valid new interval was adopted, so
        // both the poll cadence and the timeout track the hub.
        if (this.adoptHubWatermarkInterval(event.watermark_interval_ms))
            this.startWatchdog(ws);
        // NOTE: the ready watermark is NOT advanced here. At this point
        // the REST bootstrap has not run, so rows the hub produced before
        // this subscription may not be local yet. Bootstrap responses
        // carry their own watermark (advanced only on a full drain).
        if (event.watermark) this._readyWatermark = Number(event.watermark);
        // Same rule for the height map it carries: stashed, not installed. It is
        // the fallback the drain installs when the snapshot pages carried none,
        // which is what keeps a reconnect from waiting a whole heartbeat interval
        // for its first heights map.
        this._readyHeights = sanitizeHeights(event.heights);
        this.noteCapabilityCoverage(event);
    },

    // All other frames (watermark heartbeats and row events) are
    // serialized through _msgChain so a watermark frame can never
    // advance streamWatermark while a preceding row:inserted apply
    // is still awaiting its DB write.
    enqueueStreamFrame(event, connectionEpoch = this._wsEpoch,
                       selectorRevision = this._selectorRevision) {
        this._msgChain = this._msgChain.then(async () => {
            // A frame proves delivery only on the connection it arrived on. A queued
            // heartbeat from a closed socket must not advance tables certified later by
            // its replacement, even if the old message chain finishes afterward.
            if (connectionEpoch !== this._wsEpoch || selectorRevision !== this._selectorRevision) return;
            try {
                if (event.type === 'watermark') {
                    // Liveness is stamped at frame ARRIVAL in the raw ws.on('message')
                    // handler above (#2477), not here: stamping inside this serialized
                    // chain (behind awaited row applies) let a row-apply backlog
                    // terminate a healthy socket. Only stream-watermark ADVANCEMENT
                    // stays serialized here.
                    // Stream-position heartbeat: every row event produced up to ts has
                    // been delivered on this socket. Safe to advance only once the
                    // bootstrap has drained (rows from before the subscription).
                    // Do not advance while a live schema mismatch is outstanding:
                    // rows are being refused below, so certifying the stream as
                    // caught-up would settle blocks against data we did not apply.
                    // Record the hub's claimed tip BEFORE the gate. A tip the gate
                    // refuses is the evidence the stall detector runs on: without
                    // it a frozen watermark is indistinguishable from a quiet hub.
                    this.noteHubTip(event.ts);
                    this.handleWatermarkFrame(event);
                } else if (event.type === 'row:inserted' || event.type === 'row:deleted' ||
                           event.type === 'row:anchor-stamped') {
                    // Schema fail-closed check, price-event buffering
                    // (#2422), and the apply-and-refresh path all live
                    // in handleRowEvent (extracted for testability).
                    await this.handleRowEvent(event);
                }
            } catch (err) {
                getLogger().warn('HubDbSync: failed to handle WebSocket message:', err);
                // Latch the failure so the watermark gate stays shut. A row we did
                // not apply is a hole, and without the latch a later heartbeat
                // would certify the stream over it. A throw from the heartbeat
                // branch latches too, which is the fail-closed direction: only a
                // clean re-bootstrap drain re-opens the gate.
                this._applyFailureSeen = true;
            }
        });
    },

    // The socket is gone: close every gate that certified delivery on THIS connection,
    // so nothing produced while disconnected can be certified before the reconnect
    // re-bootstrap has drained the gap. The caller settles the connect promise and
    // schedules the reconnect after this.
    resetOnSocketClose() {
        getLogger().info('HubDbSync: WebSocket disconnected, reconnecting in 5s');
        this.stopWatchdog();
        this.ws = null;
        this.pauseWatermarkStall('disconnected');
        // Rows produced while disconnected won't arrive on the socket;
        // close the heartbeat gate (and freeze the watermark) until the
        // reconnect re-bootstrap has drained the gap.
        this._bootstrapDrained = false;
        this._readyCaughtUp = null;
        this._readyCaughtUpHandled = false;
        // The height watermark dies with the socket for the same reason the heartbeat
        // gate does: it certifies delivery on THIS connection, and rows produced while
        // disconnected have not arrived. A stale map left standing would let a
        // re-keyed barrier open over exactly that gap.
        this.heightWatermarks = {};
        this._readyHeights    = null;
        // Price events buffered for the drain die with the socket: their
        // inserts re-page via the re-bootstrap and their deletions are cleared
        // by the reconciliation pass the next connection's re-page from zero runs.
        // Reset the per-connection price-drain state so live price rows
        // buffer again until the reconnect re-bootstrap drains (#2422),
        // and bump the epoch so a flush racing this close cannot
        // stale-arm _priceDrained for the next connection.
        this._priceDrained = false;
        this._pendingPriceEvents = [];
        this._pendingPriceOverflow = false;
        this._wsEpoch++;
        // Reset the serialization chain so the new connection starts clean
        // rather than waiting on in-flight work from the dead socket.
        this._msgChain = Promise.resolve();
    },

    // Make a JSON GET request to the hub.
    //
    // Every exit runs through one settle latch, because a hub that dies mid-body can
    // fire several terminal events and the deadline below races them all. The local
    // `resolve`/`reject` ARE that latch.
    httpGet(path) {
        return new Promise((settleResolve, settleReject) => {
            let settled = false;
            let resolve = (v) => { if (!settled) { settled = true; settleResolve(v); } };
            let reject  = (e) => { if (!settled) { settled = true; settleReject(e); } };
            let parsed = url.parse(this.hubUrl);
            let isHttps = parsed.protocol === 'https:';
            let lib = isHttps ? https : http;
            let opts = {
                hostname: parsed.hostname,
                port:     parsed.port || (isHttps ? 443 : 80),
                path:     path,
                method:   'GET',
                headers:  {},
                timeout:  30000
            };
            let apiKey = this.mirrorApiKey();
            if (apiKey) opts.headers['x-api-key'] = apiKey;

            let req = lib.request(opts, (res) => {
                let body = '';
                res.on('data', (chunk) => { body += chunk; });
                res.on('end', () => {
                    if (res.statusCode !== 200) {
                        let error = new Error('HTTP ' + res.statusCode);
                        error.statusCode = res.statusCode;
                        if (res.statusCode === 429) {
                            let retryAfterMs = retryAfterHeaderMs(res.headers['retry-after']);
                            if (retryAfterMs !== null) error.retryAfterMs = retryAfterMs;
                        }
                        return reject(error);
                    }
                    try {
                        resolve(JSON.parse(body));
                    } catch (e) {
                        reject(new Error('invalid JSON: ' + e.message));
                    }
                });
                // A hub restarting mid-snapshot aborts the RESPONSE: 'end' never fires,
                // and req 'error' never fires either because the request itself completed.
                // Without these three the promise stays pending forever, bootstrapAll
                // never reaches the `finally` that clears `_bootstrapping`, and every
                // later reconnect and poll returns at that guard - the mirror bootstrap
                // and the settlement barriers it feeds stall until the process restarts.
                res.on('error',   (err) => { req.destroy(); reject(new Error('hub response error: ' + ((err && err.message) || err))); });
                res.on('aborted', ()    => { req.destroy(); reject(new Error('hub aborted the response before the body was complete')); });
                res.on('close',   ()    => {
                    if (res.complete) return;
                    req.destroy();
                    reject(new Error('hub closed the connection before the response body was complete'));
                });
            });
            req.on('error', reject);
            req.on('timeout', () => { req.destroy(new Error('Request timeout')); });
            // The idle-socket timer cannot bound a drip-fed body; see httpDeadlineMs.
            // Unref'd so it never holds the process open, cleared on the request's own
            // teardown so a settled call drops it.
            let deadlineTimer = setTimeout(() => {
                req.destroy();
                reject(new Error('hub request exceeded its ' + this.httpDeadlineMs + 'ms deadline'));
            }, this.httpDeadlineMs);
            if (deadlineTimer.unref) deadlineTimer.unref();
            req.once('close', () => clearTimeout(deadlineTimer));
            req.end();
        });
    },

};

module.exports = { WebSocket, transportMethods };
