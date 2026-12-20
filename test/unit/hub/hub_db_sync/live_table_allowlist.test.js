// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

const assert = require('assert');
const sinon = require('sinon');
const { HUB_SCHEMA_VERSION } = require('../../../../src/hub/hub_schema_version.js');
const HubDbSync = require('../../../../src/hub/hub_db_sync.js');
const liveEvents = require('../../../../src/hub/hub_db_sync/live_events.js');
const tables = require('../../../../src/hub/hub_db_sync/mirror_tables.js');
const { mirrorUpsertSql } = require('../../../../src/hub/hub_db_sync/row_upserts.js');

const HOSTILE_TABLES = [
    'capability_snapshots ', '`capability_snapshots`', 'xchain.capability_snapshots',
    'capability_snapshots WHERE 1=1', ['capability_snapshots'], 'CAPABILITY_SNAPSHOTS', 'users'
];

function eventStub() {
    const calls = { inserted: 0, deleted: 0 };
    return {
        calls,
        sync: {
            _priceDrained: true,
            async handleInsertedRowEvent() { calls.inserted++; },
            async handleDeletedRowEvent() { calls.deleted++; },
        },
    };
}

function dbSync() {
    const doQuery = sinon.stub().resolves([{ Field: 'snapshot_block', Type: 'bigint' }]);
    const sync = new HubDbSync({ doQuery }, {
        hubUrl: 'http://127.0.0.1', network: 'regtest', coin: 'BTC',
    });
    return { sync, doQuery };
}

describe('HubDbSync live table allowlist @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('refuses hostile inserted and deleted table values before routing', async function () {
        for (const table of HOSTILE_TABLES) {
            const made = eventStub();
            await liveEvents.handleRowEvent.call(made.sync, {
                type: 'row:inserted', schema_version: HUB_SCHEMA_VERSION, table, row: { id: 1 },
            });
            await liveEvents.handleRowEvent.call(made.sync, {
                type: 'row:deleted', schema_version: HUB_SCHEMA_VERSION, table, from_action_index: 0,
            });
            assert.deepStrictEqual(made.calls, { inserted: 0, deleted: 0 }, JSON.stringify(table));
        }
    });

    it('refuses an array bridge_transfers retraction before its quorum guards and SQL', async function () {
        const { sync, doQuery } = dbSync();
        await sync.applyRetraction({
            table: ['bridge_transfers'], source_chain: 'LTC', from_action_index: 0,
        });
        assert.strictEqual(doQuery.callCount, 0, 'no unsigned DELETE may reach the database');
    });

    it('refuses hostile names at every insert sink without querying', async function () {
        for (const table of HOSTILE_TABLES) {
            const { sync, doQuery } = dbSync();
            assert.strictEqual(await sync.applyRow(table, { snapshot_block: 1 }), false);
            assert.strictEqual(doQuery.callCount, 0, 'applyRow queried for ' + JSON.stringify(table));

            const columns = dbSync();
            await assert.rejects(() => columns.sync.localColumns(table), /mirrored table/);
            assert.strictEqual(columns.doQuery.callCount, 0, 'localColumns queried for ' + JSON.stringify(table));

            assert.throws(() => mirrorUpsertSql(table, ['snapshot_block'], '?'), /mirrored table/);
        }
    });

    it('keeps exact mirrored table constants and all security registries aligned', async function () {
        assert.strictEqual(tables.canonicalMirrorTable('capability_snapshots'), 'capability_snapshots');
        assert.strictEqual(tables.canonicalMirrorTable(['capability_snapshots']), null);
        assert.strictEqual(tables.canonicalMirrorTable('capability_snapshots '), null);

        const registered = [
            ...Object.keys(tables.RETRACTION_COLUMNS), ...tables.CHAIN_ID_FENCED_TABLES,
            ...tables.CROSS_CHAIN_TABLES, ...tables.HUB_STATE_TABLES,
            ...tables.ROOT_ARCHIVE_TABLES,
        ];
        for (const table of registered)
            assert.ok(tables.MIRRORED_TABLES.includes(table), table + ' is absent from MIRRORED_TABLES');

        const made = eventStub();
        await liveEvents.handleRowEvent.call(made.sync, {
            type: 'row:inserted', schema_version: HUB_SCHEMA_VERSION,
            table: 'capability_snapshots', row: { snapshot_block: 1 },
        });
        assert.strictEqual(made.calls.inserted, 1, 'an exact mirrored table must still route');
    });
});
