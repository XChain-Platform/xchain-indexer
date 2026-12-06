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

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const { getTestConfig } = require('../../../fixtures/config');
const Utility = require('../../../../src/utility');
const Database = require('../../../../src/db');
const observability = require('../../../../src/observability');
const diag = require('../../../../src/actions/anchor/diagnostic_events.js');

let sink;

function makeDb() {
    const config = getTestConfig();
    const util = new Utility();
    sinon.stub(util, 'logError');
    return new Database('', 0, '', '', '', { config, util });
}

function rows(prefix, count) {
    return Array.from({ length: count }, (_, index) => ({
        transfer_id: prefix + String(index).padStart(6, '0'),
        snapshot_id: prefix + String(index).padStart(6, '0'),
        snapshot_block: index + 1
    }));
}

function gaugeValue(pass) {
    const line = observability.getRegistry().render().split('\n')
        .find(value => value.startsWith(
            'xchain_indexer_cross_chain_mirror_rows_read{pass="' + pass + '"}'));
    return line ? Number(line.trim().split(' ').pop()) : null;
}

function readCount(pass) {
    const line = observability.getRegistry().render().split('\n')
        .find(value => value.startsWith(
            'xchain_indexer_cross_chain_mirror_read_seconds_count{pass="' + pass + '"}'));
    return line ? Number(line.trim().split(' ').pop()) : 0;
}

function warnings() {
    return sink.lines.filter(line => line.includes('CROSS_CHAIN_MIRROR_BACKLOG'));
}

const PASSES = [
    {
        pass: 'bridge_transfers',
        call: db => db.getFinalizedBridgeTransfersForChain(
            'regtest', 'BTC', { sql: 'effective_time <= ?', args: [1700] })
    },
    {
        pass: 'bridge_policy',
        call: db => db.getFinalizedPolicySnapshots(
            'regtest', { sql: 'effective_time <= ?', args: [1700] })
    }
];

function dbFor(mirrorRows) {
    const db = makeDb();
    sinon.stub(db, 'doQueryStrict').resolves(mirrorRows);
    return db;
}

function installMetricsHooks() {
    beforeEach(function () {
        observability._resetObservability();
        diag.resetDiagnostics();
        sink = { lines: [] };
        const push = message => sink.lines.push(message);
        observability.installObservability(null, {
            service: 'xchain-indexer', env: {},
            console: { log: push, warn: push, error: push }
        });
    });

    afterEach(function () {
        sinon.restore();
        observability._resetObservability();
        diag.resetDiagnostics();
    });
}

describe('bridge settlement mirror read metrics', function () {
    installMetricsHooks();
    for(const entry of PASSES) {
        it(entry.pass + ' records every returned mirror row', async function () {
            const all = rows('a', 60);
            const out = await entry.call(dbFor(all));

            assert.deepStrictEqual(out, all);
            assert.strictEqual(gaugeValue(entry.pass), 60);
            assert.strictEqual(readCount(entry.pass), 1);
        });

        it(entry.pass + ' records zero for an empty mirror', async function () {
            assert.deepStrictEqual(await entry.call(dbFor([])), []);
            assert.strictEqual(gaugeValue(entry.pass), 0);
            assert.strictEqual(readCount(entry.pass), 1);
        });

        it(entry.pass + ' warns once at the backlog threshold', async function () {
            await entry.call(dbFor(rows('b', diag.MIRROR_BACKLOG_WARN_ROWS - 1)));
            assert.strictEqual(warnings().length, 0);
            await entry.call(dbFor(rows('b', diag.MIRROR_BACKLOG_WARN_ROWS)));
            await entry.call(dbFor(rows('b', diag.MIRROR_BACKLOG_WARN_ROWS + 1)));
            assert.strictEqual(warnings().length, 1);
            assert.ok(warnings()[0].includes('read=' + entry.pass));
        });

        it(entry.pass + ' preserves rows when metric collection fails', async function () {
            const all = rows('c', 4);
            sinon.stub(observability.getRegistry(), 'gauge').throws(new Error('registry down'));
            diag.resetDiagnostics();

            assert.deepStrictEqual(await entry.call(dbFor(all)), all);
        });

        it(entry.pass + ' records nothing when the strict read fails', async function () {
            const db = makeDb();
            sinon.stub(db, 'doQueryStrict').rejects(new Error('mirror down'));

            await assert.rejects(() => entry.call(db), /mirror down/);
            assert.strictEqual(gaugeValue(entry.pass), null);
            assert.strictEqual(readCount(entry.pass), 0);
        });
    }
});
