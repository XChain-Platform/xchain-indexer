'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

// The hub bounds the anchored row store pages by bytes and marks a page it ended early
// with capped: true. A capped page is short but not the end, so the drain keeps paging
// while each capped page moves the cursor, and a capped page that moves nothing ends the
// drain uncertified rather than looping on it or reading it as drained.

const assert = require('assert');
const sinon = require('sinon');
const HubDbSync = require('../../../../../src/hub/hub_db_sync.js');
const { HUB_SCHEMA_VERSION } = require('../../../../../src/hub/hub_schema_version');
const { snapshotPageLimit } = require('../../../../../src/hub/hub_db_sync/mirror_tables.js');

const TABLES = ['anchor_root_batches', 'anchor_root_rows'];

function makeSync() {
    const doQuery = sinon.stub().resolves([{ max_id: null }]);
    const sync = new HubDbSync({ doQuery }, { hubUrl: 'http://hub.test', pollInterval: 50 });
    sinon.stub(sync, 'applyRow').resolves();
    sinon.stub(sync, 'releaseSnapshotWaiters').resolves();
    return sync;
}

function rows(from, count) {
    return Array.from({ length: count }, (_, i) => ({ id: from + i }));
}

function page(list, extra) {
    return Object.assign({ schema_version: HUB_SCHEMA_VERSION, rows: list, watermark: 77 }, extra || {});
}

function sinceIds(httpGet) {
    return httpGet.getCalls().map(call => Number(/since_id=(\d+)/.exec(call.args[0])[1]));
}

function registerHostileCases() {
    describe('capped pages', function () {
        for (const table of TABLES) {
            it(table + ': keeps paging past a capped short page', async function () {
                const sync = makeSync();
                const limit = snapshotPageLimit(table, 10000);
                const httpGet = sinon.stub(sync, 'httpGet');
                httpGet.onCall(0).resolves(page(rows(1, 2), { capped: true }));
                httpGet.onCall(1).resolves(page(rows(3, limit)));
                httpGet.onCall(2).resolves(page(rows(3 + limit, 1), { capped: false }));
                const mark = await sync.bootstrapTable(table);
                assert.strictEqual(mark, 77);
                assert.deepStrictEqual(sinceIds(httpGet), [0, 2, 2 + limit]);
                assert.strictEqual(sync.applyRow.callCount, 3 + limit);
            });

            it(table + ': a capped page that moves no cursor ends the drain uncertified', async function () {
                const sync = makeSync();
                const httpGet = sinon.stub(sync, 'httpGet').resolves(page([], { capped: true }));
                assert.strictEqual(await sync.bootstrapTable(table), null);
                assert.strictEqual(httpGet.callCount, 1);
            });
        }

        it('a capped page of rows the cursor already passed ends the drain uncertified', async function () {
            const sync = makeSync();
            const httpGet = sinon.stub(sync, 'httpGet');
            httpGet.onCall(0).resolves(page(rows(1, 3), { capped: true }));
            httpGet.onCall(1).resolves(page(rows(1, 3), { capped: true }));
            assert.strictEqual(await sync.bootstrapTable('anchor_root_rows'), null);
            assert.strictEqual(httpGet.callCount, 2);
        });

        it('a drain that runs out of pages on a capped page stays uncertified', async function () {
            this.timeout(60000);
            const sync = makeSync();
            let next = 1;
            const httpGet = sinon.stub(sync, 'httpGet').callsFake(async () => page(rows(next++, 1), { capped: true }));
            assert.strictEqual(await sync.bootstrapTable('anchor_root_rows'), null);
            assert.strictEqual(httpGet.callCount, 1000);
        });

        it('a capped catch-up page leaves the drain uncertified', async function () {
            const sync = makeSync();
            sync._readyMaxIds = { anchor_root_rows: 9 };
            const httpGet = sinon.stub(sync, 'httpGet');
            httpGet.onCall(0).resolves(page(rows(1, 2)));
            httpGet.onCall(1).resolves(page(rows(3, 1), { capped: true }));
            sync._drainPositions.anchor_root_rows = 0;
            const mark = await sync.bootstrapTable('anchor_root_rows');
            assert.strictEqual(httpGet.callCount, 2);
            assert.strictEqual(mark, null);
        });
    });
}

function registerHonestCases() {
    describe('uncapped pages', function () {
        for (const table of TABLES) {
            it(table + ': a short page with no capped key is drained', async function () {
                const sync = makeSync();
                const limit = snapshotPageLimit(table, 10000);
                const httpGet = sinon.stub(sync, 'httpGet');
                httpGet.onCall(0).resolves(page(rows(1, limit)));
                httpGet.onCall(1).resolves(page(rows(1 + limit, 1)));
                assert.strictEqual(await sync.bootstrapTable(table), 77);
                assert.strictEqual(httpGet.callCount, 2);
            });

            it(table + ': a short page with capped false is drained', async function () {
                const sync = makeSync();
                const httpGet = sinon.stub(sync, 'httpGet').resolves(page(rows(1, 1), { capped: false }));
                assert.strictEqual(await sync.bootstrapTable(table), 77);
                assert.strictEqual(httpGet.callCount, 1);
            });
        }

        it('only a literal true counts as capped', async function () {
            const sync = makeSync();
            const httpGet = sinon.stub(sync, 'httpGet').resolves(page(rows(1, 1), { capped: 'true' }));
            assert.strictEqual(await sync.bootstrapTable('anchor_root_rows'), 77);
            assert.strictEqual(httpGet.callCount, 1);
        });
    });
}

describe('HubDbSync capped root archive snapshot pages', function () {
    afterEach(function () { sinon.restore(); });
    registerHostileCases();
    registerHonestCases();
});
