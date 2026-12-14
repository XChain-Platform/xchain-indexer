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
 * Explorer launcher for E2E tests.
 *
 * Starts xchain-explorer's XChainExplorer class on an ephemeral HTTP port,
 * bypassing the SSL-dependent config.js and api.js entry point.
 *
 * The explorer reads directly from the test indexer database, so any state
 * written by the indexer is immediately visible through the API.
 */

'use strict';

const http    = require('http');
const express = require('express');
const cors    = require('cors');
const { parseCorsOrigin } = require('../../../src/api/cors_origin.js');
const path    = require('path');

// Set package info before requiring explorer (it reads process.env.npm_package_*)
process.env.npm_package_version = process.env.npm_package_version || '1.0.0-test';
process.env.npm_package_name    = process.env.npm_package_name    || 'xchain-explorer';

// Load the whole module at build time: DECODER_DB/INDEXER_DB are getters that
// move when a test file claims its own schemas, and pulling them out earlier
// would freeze the pre-claim base names into the explorer's config forever.
let dbConnection = null;
function loadDbConnection() {
    if (!dbConnection) dbConnection = require('../../integration/setup/db-connection');
    return dbConnection;
}

// The explorer class is required lazily so this module can be loaded (and its
// name resolution exercised) without the sibling xchain-explorer checkout.
let XChainExplorer = null;
function resolveExplorerModule(relativePath) {
    const explorerRoot = process.env.XCHAIN_EXPLORER_DIR
        || path.resolve(__dirname, '../../../../xchain-explorer');
    return path.resolve(explorerRoot, relativePath);
}

function loadExplorerClass() {
    if (!XChainExplorer) {
        XChainExplorer = require(resolveExplorerModule('src/XChainExplorer.js'));
    }
    return XChainExplorer;
}

// Explorer settings this launcher defaults when the environment leaves them unset.
// The explorer memoizes its tip reading for EXPLORER_TIP_MEMO_MS (1 s by default)
// and keys its result caches on that reading, so a read inside the window can
// answer for the block before. A scenario processes a block and reads it back
// within milliseconds, and recreates the schema between tests, so the tier reads
// the tip on every request.
const TEST_ENV_DEFAULTS = Object.freeze({ EXPLORER_TIP_MEMO_MS: '0' });

/**
 * Build a configInfo object that satisfies XChainExplorer and its db.js layer.
 * Only configures BTC regtest pointed at the test databases.
 *
 * Every database field is read off dbConnection at CALL time, so the explorer
 * connects to whichever schemas the calling test file has claimed.
 */
function buildTestConfigInfo(connection = loadDbConnection()) {
    const { DB_HOST, DB_PORT, DB_USER, DB_PASS, DECODER_DB, INDEXER_DB } = connection;
    const config = {
        COIN_NETWORKS:  { BTC: 'Bitcoin' },
        COIN_PREFIXES:  { mainnet: '', testnet: 'T', regtest: 'R' },
        COIN_SUPPORTED: { BTC: 'Bitcoin (mainnet)', TBTC: 'Bitcoin (testnet)', RBTC: 'Bitcoin (regtest)' },
        COIN_AVAILABLE: { RBTC: 'BTC (regtest)' },
        DISPENSER_LIST_DELAY: 3600,
        API: {
            host: '127.0.0.1',
            user: false,
            pass: false,
            ssl:  null,
            port: { http: 0, https: 0 }
        },
        BTC: {
            chain: { name: 'Bitcoin', tick: 'BTC', site: 'https://bitcoin.org' },
            regtest: {
                database: {
                    indexer: { db_host: DB_HOST, db_port: DB_PORT, user: DB_USER, pass: DB_PASS, name: INDEXER_DB },
                    decoder: { db_host: DB_HOST, db_port: DB_PORT, user: DB_USER, pass: DB_PASS, name: DECODER_DB },
                    checkpoint: { db_host: DB_HOST, db_port: DB_PORT, user: DB_USER, pass: DB_PASS, name: INDEXER_DB }
                },
                address: {
                    burn:      'XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
                    gas:       'XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
                    protocol:  'XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
                    community: 'XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
                    explorer:  'XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX'
                }
            }
        }
    };

    return {
        getConfig:            async () => config,
        onConfigChanged:      () => {},
        triggerConfigChanged: () => {},
        // The explorer's database layer reads every environment variable as
        // this.configInfo.env.<KEY>, the object src/config.js exports, rather
        // than touching process.env itself. This launcher bypasses config.js, so
        // it supplies the same shape, a live read-only view like the real one, so
        // a variable set after the explorer is built reads the same here as in
        // production. Without it every explorer query throws on an undefined env.
        // A variable in TEST_ENV_DEFAULTS reads its default until the caller sets it.
        env: new Proxy(Object.freeze({}), {
            get:            (_t, k) => (typeof k !== 'string' ? undefined
                : (k in process.env ? process.env[k] : TEST_ENV_DEFAULTS[k])),
            has:            (_t, k) => typeof k === 'string' && (k in process.env || k in TEST_ENV_DEFAULTS),
            set:            () => false,
            deleteProperty: () => false,
            defineProperty: () => false
        })
    };
}

/**
 * Start the explorer on an ephemeral HTTP port.
 * @returns {Promise<{server: http.Server, port: number, explorer: XChainExplorer}>}
 */
async function startExplorer() {
    const app = express();
    app.use(express.json());
    app.use(cors({ origin: parseCorsOrigin(process.env.CORS_ORIGIN || 'http://localhost'), methods: ['GET', 'POST'] }));

    const testConfigInfo = buildTestConfigInfo();
    const ExplorerClass = loadExplorerClass();
    const explorer = new ExplorerClass(app, testConfigInfo);
    await explorer.init();

    return new Promise((resolve, reject) => {
        const server = http.createServer(app);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            resolve({ server, port, explorer });
        });
        server.once('error', reject);
    });
}

/**
 * Close the explorer's MariaDB connection pools.
 * Call this before resetIndexerDb() to avoid leaked connections.
 */
async function closeExplorerPools(explorer) {
    if (explorer && explorer.db && explorer.db.pools) {
        for (const key of Object.keys(explorer.db.pools)) {
            try {
                if (explorer.db.pools[key].pool)
                    await explorer.db.pools[key].pool.end();
            } catch (e) { /* ignore cleanup errors */ }
        }
        explorer.db.pools = {};
    }
}

/**
 * Re-initialize the explorer's DB pools after a database reset.
 * Must be called after resetIndexerDb() so the explorer reconnects.
 */
async function resetExplorerPools(explorer) {
    await closeExplorerPools(explorer);
    await explorer.db.setupConnectionPools();
}

/**
 * Stop the explorer and close its database pools.
 */
async function stopExplorer(server, explorer) {
    await closeExplorerPools(explorer);
    await new Promise((resolve) => server.close(resolve));
}

module.exports = {
    startExplorer,
    stopExplorer,
    closeExplorerPools,
    resetExplorerPools,
    buildTestConfigInfo,
    resolveExplorerModule
};
