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
 * XChain Indexer - Hub DB Sync Client: row apply
 *
 * Applying one hub-served row to the local mirror: the fences every row passes,
 * the column filter against the local schema, the per-table upsert dispatch, the
 * bootstrap batch path, and the local column cache.
 *
 * Part of the hub-mirror client (src/hub/hub_db_sync.js), which installs the
 * methods here onto HubDbSync.prototype. Vendored byte-identical into
 * xchain-explorer by bin/sync-hub-mirror-client.sh: edit the xchain-indexer copy.
 *
 ********************************************************************/

const { getLogger } = require('../../observability/index.js');
const { CHAIN_ID_FENCED_TABLES, canonicalMirrorTable } = require('./mirror_tables.js');
const { LOCAL_COLUMN_CACHE_TTL_MS } = require('./mirror_bounds.js');
const { coerceMirrorValue, priceUpsertSql, applyMirrorWrite } = require('./mirror_write.js');
const { mirrorUpsertSql } = require('./row_upserts.js');
const { recordAttestationCopy } = require('./apply/attestation_copies.js');
const { canonicalBlockHeight } = require('./apply/canonical_height.js');

function isGeneratedColumn(row) {
    let expression = String(row.Generation_expression == null ? '' : row.Generation_expression).trim();
    let extra = String(row.Extra == null ? '' : row.Extra);
    return expression !== '' || /\b(?:virtual|stored|persistent)\s+generated\b/i.test(extra);
}

module.exports = {

    // Apply a run of price_snapshots rows in ONE multi-row upsert.
    //
    // Returns true only when every row in `rows` landed in that single statement;
    // false means "not applied, use the per-row path", and the caller then applies
    // the same rows through applyRow in order. Never throws for that reason: the
    // decision to batch must never be able to fail a drain that the per-row path
    // would have completed.
    //
    // Applicability is deliberately narrow. price_snapshots only (the one mirrored
    // table large enough for the round-trips to dominate), only when every row
    // presents the identical mirrored column list (so one placeholder tuple is
    // correct for all of them), and only when `status` is among those columns,
    // which is the same condition applyRow's price branch requires before it uses
    // the ODKU upgrade path. Anything else declines.
    //
    // Rows sharing a natural key inside one statement are safe: MariaDB evaluates
    // the ODKU per row against what the statement has already written, and the
    // skipped -> finalized upgrade is keyed on VALUES(status), so a chunk holding
    // both states for one round converges to the same row either order.
    async applyRowsBatched(table, rows) {
        // The chain-identity fence lives in applyRow, the single funnel every applied row
        // passes through. A batch has no per-row verdict, so a CHAIN_ID_FENCED_TABLES row must
        // never travel this path: declining here keeps the fenced tables on the per-row path
        // where the fence runs, and keeps that true if the batch is ever widened beyond
        // price_snapshots.
        if (CHAIN_ID_FENCED_TABLES.indexOf(table) !== -1) return false;
        if (table !== 'price_snapshots') return false;
        if (this._batchApplyDisabled) return false;
        if (!Array.isArray(rows) || rows.length < 2) return false;

        let allowed;
        try {
            allowed = await this.localColumns(table);
        } catch (e) {
            return false;                                    // not ready: the per-row path reports it
        }

        let cols = Object.keys(rows[0]).filter(c => c !== 'id' && allowed.has(c));
        if (cols.length === 0 || !cols.includes('status')) return false;
        let signature = cols.join('');

        let args = [];
        for (let row of rows) {
            let rowCols = Object.keys(row).filter(c => c !== 'id' && allowed.has(c));
            if (rowCols.join('') !== signature) return false;
            for (let c of cols) args.push(coerceMirrorValue(row[c], this.cachedColumnType(table, c)));
        }

        let result;
        try {
            // One InnoDB DML statement is one atomic autocommit transaction. Use the
            // strict write seam so an execution error cannot be mistaken for an empty
            // success result before the ordered per-row fallback runs.
            result = await applyMirrorWrite(this.hubDb, priceUpsertSql(cols, rows.length), args);
        } catch (e) {
            result = null;                                   // treated as "did not land", below
        }
        // The indexer reaches this write through doQueryStrict. The array check also keeps
        // compatibility with a consumer or test double that exposes only the older doQuery
        // surface and reports a swallowed error as []. An array, throw or empty result means
        // the batch did not land, so the caller re-applies the rows in order and a genuine
        // per-row failure still stops the page at the offending row.
        if (!result || Array.isArray(result)) {
            if (!this._batchApplyWarned) {
                this._batchApplyWarned = true;
                getLogger().warn('HubDbSync: batched ' + table + ' upsert did not land; falling back to ' +
                    'per-row applies for this drain (set HUB_SYNC_BATCH_APPLY=false to disable batching)');
            }
            return false;
        }
        return true;
    },

    // Apply a row to the local hub DB (INSERT IGNORE to keep idempotent).
    // Columns are FILTERED to the local mirror table's schema: the hub may serve
    // columns the mirror deliberately does not carry (e.g. state_checkpoints'
    // hub-side anchor_txid audit column; see src/sql/state_checkpoints.sql), and
    // the hub side can gain columns before this indexer updates. Without the
    // filter, one new hub column turns every mirrored insert for that table into
    // ER_BAD_FIELD_ERROR and silently kills the mirror (fleet incident 2026-06-11:
    // anchor_txid landed with the ANCHOR rollout and stopped all state_checkpoints
    // mirroring). Unknown columns are dropped, never errors.
    async applyRow(table, row) {
        table = canonicalMirrorTable(table);
        if (table === null) {
            getLogger().error('HubDbSync: refusing row apply for a non-mirrored table');
            return false;
        }
        if (typeof this.anchoredRootRowAllowed === 'function' &&
            !(await this.anchoredRootRowAllowed(table, row))) return false;
        // Chain-identity fence, first and for every path that applies a row (bootstrap
        // per-row, batch fallback, live event, buffered replay). Returns false so the
        // bootstrap's accounting can tell a refused relic from an applied row; the caller
        // moves its cursor past it either way, since a refusal is not an apply error.
        if (this.refuseForeignChainRow(table, row)) return false;
        // Network fence, on the same footing: a row for a network this mirror does not serve
        // is refused on arrival rather than mirrored and purged at the next bootstrap.
        if (await this.refuseForeignNetworkRow(table, row)) return false;
        if (table === 'capability_snapshots') {
            let snapshotBlock = canonicalBlockHeight(row && row.snapshot_block);
            if (snapshotBlock === null) {
                getLogger().warn('HubDbSync: refusing capability_snapshots row with non-canonical snapshot_block ' +
                    String(row && row.snapshot_block).slice(0, 32));
                return false;
            }
            row = Object.assign({}, row, { snapshot_block: snapshotBlock });
        }
        // Stake re-derivation fence for capability_snapshots, on the SAME footing as the
        // chain-identity fence above and for the same reason: this is the one mirrored
        // table that arrives with no authentication at all, so a hub that serves a forged
        // validator set is otherwise mirrored verbatim. A BTC node can prove the claim
        // against its own stakes; every other verdict applies the row unchanged.
        if (table === 'capability_snapshots' && await this.refuseUnprovenCapabilitySnapshot(row)) return false;
        let allowed = await this.localColumns(table);
        // A wire id is a position in one hub's stream, never mirror row identity. Every
        // table lands on its declared content UNIQUE key and receives a local surrogate id.
        let cols = Object.keys(row).filter(c => c !== 'id' && allowed.has(c));
        if (cols.length === 0) return;
        let placeholders = cols.map(() => '?').join(', ');
        let args = cols.map(c => coerceMirrorValue(row[c], this.cachedColumnType(table, c)));
        let written = await applyMirrorWrite(this.hubDb, mirrorUpsertSql(table, cols, placeholders, this.network, row.snapshot_block), args);
        if (typeof this.noteAnchoredRootBatch === 'function')
            await this.noteAnchoredRootBatch(table, row);
        // Every distinct copy of an anchor reward tuple is kept beside the first-wins row.
        if (table === 'anchor_reward_attestations') await recordAttestationCopy(this, row);
        // The batch link is carried onto the local ATTEST v1 row when the row arrives linked,
        // or when a NULL changed a stored row (affectedRows 2: a reorg retraction's clear).
        // A NULL that inserted or changed nothing has nothing to carry.
        let moved = !written || typeof written.affectedRows !== 'number' || written.affectedRows === 2;
        if (table === 'attestation_responses' && cols.includes('batch_action_index') && (row.batch_action_index != null || moved))
            await this.linkAppliedResponseToBatch(row);
    },

    // Carry a stamped batch link onto the local ATTEST v1 row the applier minted for this
    // response. Keyed on the request id, which is the only identifier the two sides share:
    // the batch is parsed on the DOGE indexer and names its responses by request_id, while
    // the v1 row was minted locally on BTC at whatever block the mirror row bound at.
    //
    // The value written is the one now STORED in the mirror rather than the one that just
    // arrived, so the upsert rule decides both copies at once, a clear included. A cleared
    // row falls back to a sibling row of the same request that still holds a link, because
    // v1 is keyed on the request alone and one row's clear must not unlink the other's.
    //
    // Best effort by design. Both columns are display links, never consensus inputs, so a
    // failure here must not fail the drain (which would defer blocks); and a response whose
    // v1 has not been applied yet matches no row, which is the case the applier closes by
    // copying the link off the mirror row when it mints the v1.
    //
    // The local indexer connection is reached through the Database back-reference rather than
    // a constructor option, so this file stays the canonical copy other services vendor: the
    // explorer runs this same client against a pool that has no indexer and no attests table,
    // and simply skips the link.
    async linkAppliedResponseToBatch(row) {
        let db = this.hubDb && this.hubDb.indexer && this.hubDb.indexer.indexerDb;
        if (!db || typeof db.setAttestationResponseBatchIndex !== 'function') return;
        try {
            // The request may hold two honest rows (a round finalized under two leader
            // slots differs only in the signed effective_time), so read the one this
            // delivery just stamped rather than whichever the planner returns first.
            let key = [String(row.network == null ? '' : row.network), String(row.request_id == null ? '' : row.request_id)];
            let stored = await this.hubDb.doQuery(
                'SELECT batch_action_index FROM attestation_responses WHERE network = ? AND request_id = ? AND effective_time = ? LIMIT 1',
                key.concat([Number(row.effective_time)]));
            if (!stored || !stored[0]) return;
            let linked = stored[0].batch_action_index;
            if (linked == null) {
                let sibling = await this.hubDb.doQuery(
                    'SELECT batch_action_index FROM attestation_responses WHERE network = ? AND request_id = ? AND batch_action_index IS NOT NULL LIMIT 1', key);
                linked = (sibling && sibling[0]) ? sibling[0].batch_action_index : null;
            }
            await db.setAttestationResponseBatchIndex(row.request_id, linked);
        } catch (e) {
            getLogger().warn('HubDbSync: could not link attestation response ' +
                String(row.request_id) + ' to its on-chain batch:', e);
        }
    },

    // Local mirror table columns, cached per table with a short TTL. Check every name
    // against MIRRORED_TABLES here as well as at the live boundary and applyRow.
    // The TTL (vs the former process-lifetime cache) bounds how long a
    // hub-side column rename/addition can keep silently NULLing the mirror: a
    // lifetime cache never re-learned the new column, so a row carrying it was
    // dropped by the applyRow filter until a manual restart. After the TTL the
    // next apply re-reads SHOW COLUMNS and self-heals. A SHOW COLUMNS every few
    // minutes per table is negligible. We do NOT invalidate eagerly on a dropped
    // column because the hub legitimately serves columns the mirror omits by
    // design (see applyRow), which would otherwise trigger a re-fetch storm.
    async localColumns(table) {
        table = canonicalMirrorTable(table);
        if (table === null) throw new Error('localColumns requires a mirrored table');
        if (!this._localColumnCache) this._localColumnCache = {};
        let entry = this._localColumnCache[table];
        if (!entry || (Date.now() - entry.fetchedAt) > LOCAL_COLUMN_CACHE_TTL_MS) {
            let rows = await this.hubDb.doQuery('SHOW COLUMNS FROM ' + table);
            // doQuery swallows a missing-table error (1146) for non-transactional
            // reads and returns [] instead of throwing. Caching an empty set here
            // would poison the mirror: every applyRow would filter to zero columns
            // and silently no-op, so a table that is merely not-created-yet (startup
            // race with the indexer's verifyTables() on a fresh reset) would never
            // mirror a row until a restart (prod rollout attempt 2026-06-17). A real
            // mirror table always has columns, so an empty result means "not ready":
            // do NOT cache it, and throw so the caller treats this bootstrap as
            // not-drained and retries.
            if (!rows || rows.length === 0)
                throw new Error('local mirror table ' + table + ' not available yet (no columns)');
            // `types` rides along on the SAME SHOW COLUMNS result the column
            // filter is built from, so type-aware value coercion costs no extra
            // query. The return value stays entry.cols: both callers and every
            // test stub of this method treat it as a plain Set of field names.
            let writableRows = rows.filter(r => !isGeneratedColumn(r));
            entry = this._localColumnCache[table] = {
                cols:      new Set(writableRows.map(r => r.Field)),
                types:     new Map(writableRows.map(r => [r.Field, String(r.Type == null ? '' : r.Type).toLowerCase()])),
                fetchedAt: Date.now()
            };
        }
        return entry.cols;
    },

    // Local column TYPE for a table already primed in the column cache. It keys
    // mirror value coercion on the schema instead of on the value's shape.
    // Returns '' (read as "unknown") when the table or column is absent from the
    // cache or the driver served no Type, which keeps the coercion's legacy
    // shape-based fallback in play. Never issues a query: applyRow awaits
    // localColumns for the same table first, so the entry is primed by then,
    // and a test that stubs localColumns simply lands on the fallback.
    cachedColumnType(table, col) {
        let entry = this._localColumnCache && this._localColumnCache[table];
        if (!entry || !entry.types) return '';
        return entry.types.get(col) || '';
    },

};
