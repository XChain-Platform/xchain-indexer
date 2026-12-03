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
const express = require('express');
const sinon = require('sinon');
const observability = require('../../../src/observability/index.js');
const { installMiddleware } = require('../../../src/api/middleware.js');
const FixedWindowStore = require('../../../src/api/rate_limit_store.js');
const { fakeIndexer } = require('../../unit/api/rpc/helpers/fake_indexer.js');

const API_KEY = 'batch-budget-key';

function requests(count){
    return Array.from({ length: count }, (_, index) => ({
        jsonrpc: '2.0', id: index + 1, method: 'ping'
    }));
}

async function serve({ ipLimit=5, keyedLimit=5 }={}){
    const app = express();
    installMiddleware(app, {
        indexer: fakeIndexer(),
        CONFIG_ENV: {
            INDEXER_RATE_LIMIT_RPM: String(ipLimit),
            INDEXER_RATE_LIMIT_KEYED_RPM: String(keyedLimit)
        },
        INDEXER_NETWORK: 'regtest',
        INDEXER_API_KEY: API_KEY,
        ALLOW_UNAUTHED: false,
        WRITE_METHODS: new Set(),
        GATED_EXEC_METHODS: new Set(),
        FEDERATION_READ_METHODS: new Set()
    });
    app.post('/', (req, res) => res.json({ ok: true }));
    const server = await new Promise(resolve => {
        const listening = app.listen(0, () => resolve(listening));
    });
    const port = server.address().port;
    return {
        async post(body, key){
            const headers = { 'content-type': 'application/json' };
            if(key) headers['x-api-key'] = key;
            const response = await fetch(`http://127.0.0.1:${port}/`, {
                method: 'POST', headers, body: JSON.stringify(body)
            });
            return { status: response.status, headers: response.headers, json: await response.json() };
        },
        close(){ return new Promise(resolve => server.close(resolve)); }
    };
}

describe('JSON-RPC batch element rate limit @regression @tier1', function () {
    let api;

    beforeEach(function () {
        sinon.stub(observability.getLogger(), 'warn');
        sinon.stub(observability.getLogger(), 'error');
    });

    afterEach(async function () {
        if(api) await api.close();
        api = null;
        sinon.restore();
        observability._resetObservability();
    });

    it('charges every anonymous batch element to the client budget', async function () {
        api = await serve({ ipLimit: 5 });
        assert.strictEqual((await api.post(requests(5))).status, 200);
        const refused = await api.post(requests(1));
        assert.strictEqual(refused.status, 429);
        assert.strictEqual(refused.json.error.code, -32600);
    });

    it('refuses a batch that exceeds the remaining budget', async function () {
        api = await serve({ ipLimit: 5 });
        assert.strictEqual((await api.post(requests(6))).status, 429);
    });

    it('advertises remaining calls after charging a batch', async function () {
        api = await serve({ ipLimit: 10 });
        const response = await api.post(requests(3));
        assert.strictEqual(response.status, 200);
        assert.strictEqual(response.headers.get('ratelimit-remaining'), '7');
    });

    it('keeps authenticated and anonymous batch budgets separate', async function () {
        api = await serve({ ipLimit: 5, keyedLimit: 5 });
        assert.strictEqual((await api.post(requests(5), API_KEY)).status, 200);
        assert.strictEqual((await api.post(requests(1))).status, 200);
    });

    it('keeps the existing maximum batch size guard', async function () {
        api = await serve({ ipLimit: 200 });
        assert.strictEqual((await api.post(requests(101))).status, 413);
    });

    it('accumulates multi-hit charges in one fixed window', async function () {
        const store = new FixedWindowStore();
        assert.strictEqual(store.incrementBy('client', 3).totalHits, 3);
        assert.strictEqual(store.incrementBy('client', 2).totalHits, 5);
        assert.strictEqual((await store.get('client')).totalHits, 5);
    });
});
