// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const { execFileSync } = require('child_process');
const http = require('http');
const ws = require('ws');

const HubDbSync = require('../../../../src/hub/hub_db_sync.js');
const createHubSelector = require('../../../../src/hub/hub_db_sync/hub_selector.js');

const WebSocketServer = ws.WebSocketServer || ws.Server;

let originalFeedKey;
let originalApiKey;
let hub;
let sync;

function restoreEnv(name, value) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
}

function startHub() {
    return new Promise((resolve) => {
        const seen = { snapshotKey: null, subscribeKey: null, hubListKey: null };
        const server = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            if (req.method === 'POST') {
                seen.hubListKey = req.headers['x-api-key'] || '';
                res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { hubs: [] } }));
                return;
            }
            seen.snapshotKey = req.headers['x-api-key'];
            res.end(JSON.stringify({ rows: [] }));
        });
        const socketServer = new WebSocketServer({ server });
        socketServer.on('connection', (socket, req) => {
            seen.subscribeKey = req.headers.authorization;
            socket.send(JSON.stringify({ type: 'ready' }));
        });
        server.listen(0, '127.0.0.1', () => resolve({
            seen,
            server,
            socketServer,
            url: 'http://127.0.0.1:' + server.address().port
        }));
    });
}

async function closeHub() {
    if (sync) {
        sync.stop();
        sync = null;
    }
    if (!hub) return;
    for (const socket of hub.socketServer.clients) socket.terminate();
    await new Promise((resolve) => hub.socketServer.close(resolve));
    hub.server.closeAllConnections && hub.server.closeAllConnections();
    await new Promise((resolve) => hub.server.close(resolve));
    hub = null;
}

async function collectHeaders() {
    hub = await startHub();
    sync = new HubDbSync({ doQuery: async () => [] }, { hubUrl: hub.url });
    sync.running = true;
    await sync.connectWebSocket();
    await sync.httpGet('/hub-db/snapshot/oracle_prices');
    return {
        apiKey: sync.apiKey,
        feedApiKey: sync.feedApiKey,
        snapshotKey: hub.seen.snapshotKey,
        subscribeKey: hub.seen.subscribeKey
    };
}

describe('HubDbSync feed authentication', function () {
    beforeEach(function () {
        originalFeedKey = process.env.HUB_FEED_API_KEY;
        originalApiKey = process.env.HUB_API_KEY;
        delete process.env.HUB_FEED_API_KEY;
        delete process.env.HUB_API_KEY;
    });

    afterEach(async function () {
        await closeHub();
        restoreEnv('HUB_FEED_API_KEY', originalFeedKey);
        restoreEnv('HUB_API_KEY', originalApiKey);
    });

    it('presents HUB_FEED_API_KEY to mirror requests while retaining HUB_API_KEY', async function () {
        process.env.HUB_FEED_API_KEY = 'feed-key';
        process.env.HUB_API_KEY = 'bulk-key';

        const seen = await collectHeaders();

        assert.strictEqual(seen.apiKey, 'bulk-key');
        assert.strictEqual(seen.feedApiKey, 'feed-key');
        assert.strictEqual(seen.subscribeKey, 'Bearer feed-key');
        assert.strictEqual(seen.snapshotKey, 'feed-key');
    });

    it('leaves push and reorg credentials on their dedicated environment keys', function () {
        const script = [
            "const HubClient = require('./src/hub/hub_client.js');",
            "const client = new HubClient('http://hub.example.com');",
            'process.stdout.write(JSON.stringify({ apiKey: client.apiKey, reorgApiKey: client.reorgApiKey }));'
        ].join('');
        const output = execFileSync(process.execPath, ['-e', script], {
            cwd: process.cwd(),
            encoding: 'utf8',
            env: Object.assign({}, process.env, {
                HUB_API_KEY: 'bulk-key',
                HUB_FEED_API_KEY: 'feed-key',
                HUB_REORG_API_KEY: 'reorg-key'
            })
        });

        assert.deepStrictEqual(JSON.parse(output), {
            apiKey: 'bulk-key',
            reorgApiKey: 'reorg-key'
        });
    });

    it('falls back to HUB_API_KEY for subscriptions and snapshots', async function () {
        process.env.HUB_API_KEY = 'bulk-key';

        const seen = await collectHeaders();

        assert.strictEqual(seen.apiKey, 'bulk-key');
        assert.strictEqual(seen.feedApiKey, '');
        assert.strictEqual(seen.subscribeKey, 'Bearer bulk-key');
        assert.strictEqual(seen.snapshotKey, 'bulk-key');
    });
    registerLearnedHubKeyTests();
});

function registerLearnedHubKeyTests() {
    it('does not fall back to the bulk key for a learned hub', function () {
        const seed = 'http://seed.example.com';
        const learned = 'http://learned.example.com';
        const selector = createHubSelector('testnet', {
            hubSeedUrls: seed, hubApiUrl: '', randomInt: (max) => max - 1
        });
        selector.merge([learned]);
        const learnedIndex = selector.status().candidates.indexOf(learned);
        for(let i = 0; i < learnedIndex; i++) selector.advance('test');
        const learnedSync = new HubDbSync({ doQuery: async () => [] }, {
            selector, apiKey: 'bulk-key', feedApiKey: ''
        });
        learnedSync.captureConnectionAddress();

        assert.strictEqual(learnedSync.hubUrl, learned);
        assert.strictEqual(learnedSync.mirrorApiKey(), '');
        learnedSync.feedApiKey = 'feed-key';
        assert.strictEqual(learnedSync.mirrorApiKey(), 'feed-key');
    });

    it('sends no bulk key to a learned hub on gethubs, subscribe or snapshot', async function () {
        const seen = await collectSelectorHeaders((hubUrl) => {
            const selector = createHubSelector('testnet', {
                hubSeedUrls: 'http://seed.example.com', hubApiUrl: '', randomInt: (max) => max - 1
            });
            selector.merge([hubUrl]);
            for (let i = 0; i < 4 && selector.current() !== hubUrl; i++) selector.advance('test');
            return selector;
        });

        assert.strictEqual(seen.hubUrl, hub.url);
        assert.strictEqual(seen.hubListKey, '');
        assert.strictEqual(seen.subscribeKey, undefined);
        assert.strictEqual(seen.snapshotKey, undefined);
    });

    it('sends the bulk key to a configured hub on gethubs, subscribe and snapshot', async function () {
        const seen = await collectSelectorHeaders((hubUrl) => createHubSelector('testnet', {
            hubSeedUrls: hubUrl, hubApiUrl: ''
        }));

        assert.strictEqual(seen.hubUrl, hub.url);
        assert.strictEqual(seen.hubListKey, 'bulk-key');
        assert.strictEqual(seen.subscribeKey, 'Bearer bulk-key');
        assert.strictEqual(seen.snapshotKey, 'bulk-key');
    });
}

async function collectSelectorHeaders(buildSelector) {
    hub = await startHub();
    sync = new HubDbSync({ doQuery: async () => [] }, {
        selector: buildSelector(hub.url), apiKey: 'bulk-key', feedApiKey: ''
    });
    sync.running = true;
    await sync.connectWebSocket();
    await sync.fetchHubList();
    await sync.httpGet('/hub-db/snapshot/oracle_prices');
    return {
        hubUrl: sync.hubUrl,
        hubListKey: hub.seen.hubListKey,
        subscribeKey: hub.seen.subscribeKey,
        snapshotKey: hub.seen.snapshotKey
    };
}
