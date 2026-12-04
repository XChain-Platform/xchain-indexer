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
 * XChain Indexer - Hub DB Sync Client: live events
 *
 * Routing one live row event from the subscription stream, and the price-event
 * buffer that holds live rounds until the price bootstrap has drained.
 *
 * Part of the hub-mirror client (src/hub/hub_db_sync.js), which installs the
 * methods here onto HubDbSync.prototype. Vendored byte-identical into
 * xchain-explorer by bin/sync-hub-mirror-client.sh: edit the xchain-indexer copy.
 *
 ********************************************************************/

const { getLogger } = require('../../observability/index.js');
const { HUB_SCHEMA_VERSION } = require('../hub_schema_version');
const { hasExpectedSchemaVersion, schemaVersionLabel } = require('./schema_version_check.js');
const { CROSS_CHAIN_TABLES, MIRRORED_TABLES, canonicalMirrorTable } = require('./mirror_tables.js');
const { PENDING_PRICE_EVENT_CAP } = require('./mirror_bounds.js');
const { applyMirrorWrite } = require('./mirror_write.js');

module.exports = {

    // Route one live row event (row:inserted / row:deleted) from the
    // subscription stream. Split from the socket handler so the buffering
    // decision is unit-testable; always invoked through _msgChain, so calls
    // are serialized against each other and against the drain-time flush.
    // Order matters: the schema fail-closed check runs first (a mismatched
    // row must freeze the watermark gate even mid-bootstrap and must never be
    // buffered for a later replay), then price_snapshots events are BUFFERED
    // while this connection's price bootstrap has not drained (#2422; see the
    // constructor note: applying them early holes the mirror under the
    // still-draining REST pull and every MAX()-based refresh would open the
    // height barrier over the hole), and only then does the normal
    // apply-and-refresh path run.
    async handleRowEvent(event) {
        if (!hasExpectedSchemaVersion(event.schema_version)) {
            // Schema-version mismatch: the hub is broadcasting a mirror row shape
            // this indexer was not built for, so applying it (or its retraction)
            // risks dropping a consensus-relevant column and forking the ledger.
            // Fail closed: do not apply, do not advance the watermark, so the
            // barrier stays shut and the block is deferred rather than settled
            // against mismatched mirror data.
            getLogger().error('HubDbSync: hub schema_version ' + schemaVersionLabel(event.schema_version) +
                ' != local ' + HUB_SCHEMA_VERSION + ' for ' + event.table +
                '; refusing to apply row. Restart this indexer after upgrading the hub.');
            // Freeze the watermark gate until a clean re-bootstrap, so a
            // following heartbeat cannot certify the stream as caught-up
            // while we are dropping rows we cannot apply.
            this._schemaMismatchSeen = true;
            // The refused row may be an in-place change below a stored position, which
            // only a page from zero re-serves. Owe every table one, so the latch clears
            // only once a drain opened after this refusal has applied it.
            this.markRepageOwed(MIRRORED_TABLES);
            this._priceRepageFloor = null;
            return;
        }
        const table = canonicalMirrorTable(event.table);
        if (table === null) {
            getLogger().error('HubDbSync: refusing row event with non-mirrored table value of type ' +
                typeof event.table);
            return;
        }
        event = Object.assign({}, event, { table });
        if (event.type === 'row:anchor-stamped' && event.table === 'cross_chain_matches') {
            await this.applyMatchAnchorStamp(event);
            return;
        }
        if (event.table === 'price_snapshots' && !this._priceDrained) {
            this.bufferPriceEvent(event);
            return;
        }
        if (event.type === 'row:inserted' && event.table && event.row) {
            await this.handleInsertedRowEvent(event);
        } else if (event.type === 'row:deleted' && event.table) {
            await this.handleDeletedRowEvent(event);
        }
    },

    async handleInsertedRowEvent(event) {
        // A live cross-chain row naming another chain is the one case where the mirror
        // may be the stale side: a consumer that learned its expectation FROM the hub
        // re-asks the hub once before refusing, so a venue re-genesis the hub has
        // adopted cannot strand a running DOGE/LTC mirror. A locally-measured
        // expectation is never adopted away from (see maybeAdoptHubChainId).
        await this.maybeAdoptHubChainId(event.table, event.row);
        await this.applyRow(event.table, event.row);
        this.reportRefusedChainRows(event.table);
        this.reportRefusedNetworkRows(event.table);
        if (!this._failoverPendingDrain) await this.refreshInsertedTable(event.table);
    },

    async refreshInsertedTable(table) {
        if (table === 'price_snapshots')     await this.refreshPriceSyncHeight();
        if (table === 'oracle_prices')       await this.refreshOracleSyncTimestamp();
        if (table === 'cross_chain_matches') await this.refreshMatchSyncTimestamp();
        if (table === 'cross_chain_calls')   await this.refreshCallSyncTimestamp();
        if (table === 'bridge_transfers')    await this.refreshBridgeSyncTimestamp();
        if (table === 'policy_snapshots')    await this.refreshPolicySyncTimestamp();
        if (table === 'list_snapshots')      await this.refreshListShareSyncState();
        if (CROSS_CHAIN_TABLES.indexOf(table) !== -1) await this.releaseSnapshotWaiters();
    },

    async handleDeletedRowEvent(event) {
        await this.applyRetraction(event);
        if (this._failoverPendingDrain) return;
        if (event.table === 'price_snapshots')     await this.refreshPriceSyncHeight();
        if (event.table === 'oracle_prices')       await this.refreshOracleSyncTimestamp();
        if (event.table === 'cross_chain_matches') await this.refreshMatchSyncTimestamp();
        if (event.table === 'cross_chain_calls')   await this.refreshCallSyncTimestamp();
        // bridge_transfers refreshes inside applyRetraction (the only path that can
        // delete one), so it is deliberately not repeated here; policy_snapshots and
        // list_snapshots are never retracted at all.
        if (event.table === 'cross_chain_matches' || event.table === 'cross_chain_calls')
            await this.releaseSnapshotWaiters();
    },

    // Apply only the post-archive metadata to a match the mirror already admitted.
    // There is deliberately no INSERT fallback: a missing row stays missing until a
    // REST bootstrap evaluates the full row through the normal admission path.
    async applyMatchAnchorStamp(event) {
        if (typeof event.match_id !== 'string' || event.match_id.length === 0 ||
            typeof event.anchor_txid !== 'string' || event.anchor_txid.length === 0) return;
        await applyMirrorWrite(this.hubDb,
            'UPDATE cross_chain_matches SET anchor_txid = COALESCE(anchor_txid, ?) WHERE match_id = ?',
            [event.anchor_txid, event.match_id]);
    },

    // Queue a live price_snapshots event for replay after the price bootstrap
    // drains (#2422). Inserts AND deletions buffer: replaying a fenced
    // retraction before the insert it retracts would no-op the delete and then
    // re-insert the retracted row, so arrival order is consensus-relevant. On
    // overflow the buffer is abandoned and flagged: the flush then reports the
    // table not-drained so bootstrapAll re-pages the dropped rows straight
    // from the hub (they are in its DB) instead of opening the gate over the
    // loss. A dropped deletion is cleared the same way as one missed while
    // disconnected: price_snapshots is still owed its re-page from zero on this
    // connection, and that complete page runs reconcileForeignPriceRounds.
    bufferPriceEvent(event) {
        if (this._pendingPriceOverflow) return;
        if (this._pendingPriceEvents.length >= PENDING_PRICE_EVENT_CAP) {
            getLogger().error('HubDbSync: pending price_snapshots event buffer overflow (' +
                PENDING_PRICE_EVENT_CAP + '); discarding and forcing a re-drain');
            this._pendingPriceOverflow = true;
            this._pendingPriceEvents = [];
            return;
        }
        this._pendingPriceEvents.push(event);
    },

    // Replay the live price_snapshots events buffered during the bootstrap
    // drain, in arrival order. Returns true when every buffered event applied
    // (re-receives of rows the final drain pages already fetched are harmless:
    // the price upsert is idempotent). On a failure it stops AT the failed
    // event, keeping it and the tail buffered, and returns false so the caller
    // reports the table not-drained: the wire position stays at the contiguous
    // drain frontier, the retry re-fetches the failed row over REST, and a
    // persistently bad row wedges the barrier (defer) rather than silently
    // forking, the module's fail-closed contract (BOOTSTRAP-HOLE-1).
    async flushPendingPriceEvents() {
        if (this._pendingPriceOverflow) {
            this._pendingPriceOverflow = false;
            this._pendingPriceEvents = [];
            return false;
        }
        while (this._pendingPriceEvents.length > 0) {
            let event = this._pendingPriceEvents[0];
            try {
                if (event.type === 'row:inserted' && event.row) {
                    await this.applyRow('price_snapshots', event.row);
                } else if (event.type === 'row:deleted') {
                    await this.applyRetraction(event);
                }
            } catch (err) {
                getLogger().warn('HubDbSync: failed to replay buffered price_snapshots event:', err);
                // The event stays at the head of the buffer and the table reports
                // not-drained, but the watermark gate has its own key: latch here too so a
                // heartbeat arriving before the retry cannot certify coverage.
                this._applyFailureSeen = true;
                return false;
            }
            this._pendingPriceEvents.shift();
        }
        return true;
    },

};
