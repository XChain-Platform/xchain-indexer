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

// Class guard for wire-named tables in the hub mirror client. The frame types come from
// the dispatcher's own comparisons and the sinks from the composed HubDbSync prototype,
// so a new frame type or a new table-taking method is driven without editing this file.
// The file is shared byte-for-byte by every repo that vendors the mirror client.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

const SRC = path.resolve(__dirname, '../../../../../src/hub');
const HubDbSync = require(path.join(SRC, 'hub_db_sync.js'));
const { HUB_SCHEMA_VERSION } = require(path.join(SRC, 'hub_schema_version.js'));
const { MIRRORED_TABLES } = require(path.join(SRC, 'hub_db_sync/mirror_tables.js'));

const PROBE = 'zz_wire_probe';
const HOSTILE_TABLES = [
    PROBE, 'balances', 'PRICE_SNAPSHOTS', 'oracle_prices ', '`oracle_prices`',
    'oracle_prices (pair) VALUES (1); DROP TABLE ' + PROBE + '; -- ',
    ['oracle_prices'], { 0: 'oracle_prices' }, 7, null,
];
const HOSTILE_TOKENS = [PROBE, 'balances', 'PRICE_SNAPSHOTS', '`oracle_prices`', 'oracle_prices ('];
const WRITE_SQL = /^\s*(INSERT|REPLACE|UPDATE|DELETE)\b/i;

// Methods that open sockets or long-lived timers rather than act on a table.
const LIFECYCLE = new Set(['constructor', 'start', 'stop', 'connect', 'connectWebSocket',
    'startWatchdog', 'stopWatchdog', 'scheduleReconnect']);

// Methods that put their table argument into SQL unchecked. Each is reached only with a
// table the caller already canonicalised: openTableDrain runs localColumns(table) first,
// which refuses every non-mirrored name, and the remaining calls pass literals.
const INTERNAL_TABLE_SINKS = new Map([
    ['localMaxId', 'called with literal capability_snapshots or oracle_prices drains only'],
    ['purgeForeignNetworkRows', 'reached from openTableDrain after localColumns refused non-mirrored names'],
    ['foreignNetworkRowNames', 'reached only through purgeForeignNetworkRows'],
]);

function sourceFiles(dir) {
    let out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out = out.concat(sourceFiles(full));
        else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
}

function typeComparedLiterals(src) {
    const found = new Set();
    const visit = (node) => {
        if (!node || typeof node.type !== 'string') return;
        if (node.type === 'BinaryExpression' && /^[!=]==?$/.test(node.operator)) {
            for (const [a, b] of [[node.left, node.right], [node.right, node.left]]) {
                const named = a.type === 'MemberExpression' && !a.computed && a.property.name === 'type';
                if (named && b.type === 'Literal' && typeof b.value === 'string') found.add(b.value);
            }
        }
        for (const key of Object.keys(node)) {
            const value = node[key];
            if (Array.isArray(value)) value.forEach(visit);
            else if (value && typeof value.type === 'string') visit(value);
        }
    };
    visit(acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true }));
    return found;
}

function dispatchedFrameTypes() {
    const files = [path.join(SRC, 'hub_db_sync.js')].concat(sourceFiles(path.join(SRC, 'hub_db_sync')));
    const types = new Set();
    for (const file of files)
        for (const literal of typeComparedLiterals(fs.readFileSync(file, 'utf8'))) types.add(literal);
    return [...types].filter(t => t !== 'ready');
}

function recordingSync() {
    const statements = [];
    const doQuery = async (sql) => {
        statements.push(String(sql));
        if (/^\s*SHOW COLUMNS/i.test(sql))
            return ['id', 'pair', 'price', 'network', 'table_name', 'x'].map(Field => ({ Field, Type: 'varchar(64)' }));
        return [];
    };
    const sync = new HubDbSync({ doQuery }, { hubUrl: 'http://127.0.0.1:9', network: 'regtest', coin: 'BTC' });
    sync._priceDrained = true;
    return { sync, statements };
}

async function feedFrames(frames) {
    const made = recordingSync();
    const ws = {};
    made.sync.ws = ws;
    for (const frame of frames) {
        made.sync.onSocketFrame(ws, Buffer.from(JSON.stringify(frame)), () => {});
    }
    await made.sync._msgChain;
    return made.statements;
}

async function feedFrame(frame) {
    return feedFrames([frame]);
}

function hostileFrame(type, table) {
    return { type, schema_version: HUB_SCHEMA_VERSION, table,
        row: { id: 1, pair: 'BTC/USD', price: '1', network: 'regtest', x: 1 },
        from_action_index: 0, source_chain: 'BTC', ts: 1 };
}

function hostileHits(statements) {
    return statements.filter(sql => HOSTILE_TOKENS.some(token => sql.includes(token)));
}

async function driveMethod(name) {
    const made = recordingSync();
    const shapes = [[PROBE, { x: 1 }], [{ type: 'row:inserted', table: PROBE, row: { x: 1 } }],
        [{ table: PROBE, fetched: 0, pending: [{ row: { x: 1 } }] }, [{ x: 1 }]]];
    for (const args of shapes) {
        try {
            await Promise.race([Promise.resolve().then(() => made.sync[name](...args)),
                new Promise(resolve => setTimeout(resolve, 50))]);
        } catch (err) { /* a refusal by throw is the safe outcome */ }
    }
    quiesce(made.sync);
    return made.statements.filter(sql => sql.includes(PROBE));
}

async function driveMethodAfterFrame(name) {
    const made = recordingSync();
    const ws = {};
    made.sync.ws = ws;
    made.sync.onSocketFrame(ws, Buffer.from(JSON.stringify(hostileFrame('row:inserted', PROBE))), () => {});
    await made.sync._msgChain;
    try {
        await Promise.race([Promise.resolve().then(() => made.sync[name](
            { type: 'row:deleted', table: 'oracle_prices', row: { x: 1 } })),
        new Promise(resolve => setTimeout(resolve, 50))]);
    } catch (err) { /* a refusal by throw is the safe outcome */ }
    quiesce(made.sync);
    return made.statements.filter(sql => sql.includes(PROBE));
}

// A driven method may arm a poll, reconnect, watchdog or proof-retry timer; clear them
// all so one method's timers cannot fire into the next drive or hold the run open.
function quiesce(sync) {
    for (const stop of ['stop', 'stopWatchdog']) {
        try { sync[stop](); } catch (err) { /* nothing was started */ }
    }
    clearTimeout(sync._capabilityProofRetryTimer);
    sync._capabilityProofRetryTimer = null;
}

// Refuse every outbound request so a driven transport method fails fast and offline.
function offlineRequest() {
    const { EventEmitter } = require('events');
    const req = new EventEmitter();
    req.end = () => setImmediate(() => req.emit('error', new Error('offline test harness')));
    req.write = () => true;
    req.destroy = () => {};
    req.setTimeout = () => req;
    return req;
}

function useOfflineHttp() {
    const http = require('http');
    const https = require('https');
    const saved = { http: http.request, https: https.request, httpGet: http.get, httpsGet: https.get };
    before(function () {
        http.request = https.request = http.get = https.get = offlineRequest;
    });
    after(function () {
        http.request = saved.http;
        https.request = saved.https;
        http.get = saved.httpGet;
        https.get = saved.httpsGet;
    });
}

describe('Hub mirror wire-table class guard @security', function () {
    this.timeout(120000);
    useOfflineHttp();

    it('derives the frame types from the dispatcher itself', function () {
        const types = dispatchedFrameTypes();
        assert.ok(types.includes('row:inserted') && types.includes('row:deleted'),
            'frame types read from source: ' + JSON.stringify(types));
    });

    it('applies a mirrored table frame, so the sink is reachable', async function () {
        const statements = await feedFrame({ type: 'row:inserted', schema_version: HUB_SCHEMA_VERSION,
            table: 'oracle_prices', row: { id: 1, pair: 'BTC/USD', price: '1', network: 'regtest' } });
        assert.ok(statements.some(sql => WRITE_SQL.test(sql) && sql.includes('oracle_prices')),
            'positive control wrote nothing: ' + JSON.stringify(statements));
    });

    it('never writes or names a hostile table for any dispatched frame type', async function () {
        const failures = [];
        for (const type of dispatchedFrameTypes()) {
            for (const table of HOSTILE_TABLES) {
                const statements = await feedFrame(hostileFrame(type, table));
                const bad = statements.filter(sql => WRITE_SQL.test(sql)).concat(hostileHits(statements));
                if (bad.length) failures.push(type + ' ' + JSON.stringify(table) + ' -> ' + bad[0]);
            }
        }
        assert.deepStrictEqual(failures, []);
    });

    it('never carries a hostile table from one dispatched frame into the next', async function () {
        const types = dispatchedFrameTypes();
        const failures = [];
        for (const first of types) {
            for (const second of types) {
                const statements = await feedFrames([
                    hostileFrame(first, PROBE), hostileFrame(second, PROBE),
                ]);
                const bad = statements.filter(sql => WRITE_SQL.test(sql)).concat(hostileHits(statements));
                if (bad.length) failures.push(first + ' then ' + second + ' -> ' + bad[0]);
            }
        }
        assert.deepStrictEqual(failures, []);
    });

    it('keeps every mirrored table on the canonical allowlist', function () {
        assert.ok(MIRRORED_TABLES.length > 0);
        for (const table of MIRRORED_TABLES) assert.strictEqual(typeof table, 'string');
    });
});

describe('Hub mirror prototype wire-table class guard @security', function () {
    this.timeout(120000);
    useOfflineHttp();

    it('refuses a hostile table at every table-taking HubDbSync method', async function () {
        const names = Object.getOwnPropertyNames(HubDbSync.prototype)
            .filter(n => typeof HubDbSync.prototype[n] === 'function' && !LIFECYCLE.has(n));
        assert.ok(names.length > 50, 'prototype enumeration found only ' + names.length + ' methods');
        const leaking = [];
        for (const name of names) {
            const hits = await driveMethod(name);
            if (hits.length && !INTERNAL_TABLE_SINKS.has(name)) leaking.push(name + ' -> ' + hits[0]);
            if (!hits.length && INTERNAL_TABLE_SINKS.has(name)) leaking.push(name + ' is allowlisted but no longer leaks');
        }
        for (const name of INTERNAL_TABLE_SINKS.keys())
            if (!names.includes(name)) leaking.push(name + ' is allowlisted but no longer exists');
        assert.deepStrictEqual(leaking, []);
    });

    it('never carries a dispatched table through this storage into a prototype member', async function () {
        const names = Object.getOwnPropertyNames(HubDbSync.prototype)
            .filter(n => typeof HubDbSync.prototype[n] === 'function' && !LIFECYCLE.has(n));
        const leaking = [];
        for (const name of names) {
            const hits = await driveMethodAfterFrame(name);
            if (hits.length) leaking.push(name + ' -> ' + hits[0]);
        }
        assert.deepStrictEqual(leaking, []);
    });
});
