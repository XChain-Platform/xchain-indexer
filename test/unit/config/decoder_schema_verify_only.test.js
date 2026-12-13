'use strict';

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// INDEXER_DECODER_SCHEMA_VERIFY_ONLY: boot reads the decoder schema's existence and never
// issues CREATE DATABASE on the decoder server. Judged on the SQL the real Database methods
// send through a recording mariadb connection, so no live database is involved.

const assert  = require('assert');
const Module  = require('module');
const Database = require('../../../src/db');

const startupPath = require.resolve('../../../src/XChainIndexer/startup.js');
const schemaSetupPath = require.resolve('../../../src/db/database/schema_setup.js');
const configEnv = {};
// The mariadb module schema_setup.js sees; each test installs its own recording connection.
const fakeMariadb = { createConnection: null };
const quietLogger = { getLogger: () => ({ info(){}, warn(){}, error(){} }) };

// Load one module fresh with the named requires stubbed, leaving the require cache as found.
function loadWithStubs(modulePath, stubs){
    const originalLoad = Module._load;
    Module._load = function(request){
        if(Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
        return originalLoad.apply(this, arguments);
    };
    const saved = require.cache[modulePath];
    delete require.cache[modulePath];
    try {
        return require(modulePath);
    } finally {
        Module._load = originalLoad;
        if(saved) require.cache[modulePath] = saved;
        else delete require.cache[modulePath];
    }
}

// startup.js with its heavy collaborators stubbed and a mutable CONFIG_ENV.
function loadStartup(){
    const emptyClass = class {};
    const stubs = {
        '../protocol_changes.js': emptyClass,
        '../db': emptyClass,
        '../actions/index.js': emptyClass,
        '../rollback/index.js': emptyClass,
        '../chain/mapper.js': emptyClass,
        '../hub/hub_client.js': emptyClass,
        '../hub/hub_db_sync.js': emptyClass,
        '../hub/hub_db_sync/hub_selector.js': () => ({}),
        '../consensus/doge_peer_clients/anchor_proof_client.js': emptyClass,
        '../consensus/doge_peer_clients/rollcall_proof_client.js': { RollcallProofClient: emptyClass },
        '../hub/hub_push_queue.js': emptyClass,
        '../chain/utxo_tracker.js': emptyClass,
        '../chain/genesis.js': emptyClass,
        '../observability/index.js': quietLogger,
        '../config.js': { CONFIG_ENV: configEnv },
    };
    return loadWithStubs(startupPath, stubs);
}

const startup = loadStartup();
const schemaSetup = loadWithStubs(schemaSetupPath, {
    mariadb: fakeMariadb,
    '../../observability/index.js': quietLogger,
});

// The decoder server one test boots against: whether it holds the schema, every statement
// sent to it, and how far the boot got past the existence check.
const server = { sql: [], boot: [], schemaExists: true };

// A recording mariadb connection to that server; a CREATE DATABASE brings the schema into being.
function recordingConnection(){
    return {
        async query(statement){
            server.sql.push(statement);
            if(/^CREATE DATABASE/i.test(statement)) server.schemaExists = true;
            return /information_schema\.schemata/i.test(statement) && server.schemaExists ? [{}] : [];
        },
        async end(){},
    };
}

// A decoder Database on the real schema_setup methods, with the boot-log reads stubbed.
function decoderDb(){
    const db = Object.create(Database.prototype);
    db.createDatabase = schemaSetup.createDatabase;
    db.verifyDatabase = schemaSetup.verifyDatabase;
    Object.assign(db, { host: 'decoder-host', user: 'reader', pass: 'x', port: 3306,
        dbName: 'xchain_decoder', util: { sleep: async () => {} } });
    db.countDecoderSchemaMigrationsTable = async () => { server.boot.push('schema_migrations'); return [{ cnt: 1 }]; };
    db.countDecoderTransactionsTable = async () => [{ cnt: 1 }];
    return db;
}

function indexer(){
    return {
        decoderDb: decoderDb(),
        decoderDbName: 'xchain_decoder',
        util: { throwError(message){ throw new Error(message); } },
    };
}

describe('Indexer boot: INDEXER_DECODER_SCHEMA_VERIFY_ONLY', function () {
    let sql;

    beforeEach(function () {
        Object.assign(server, { sql: [], boot: [], schemaExists: true });
        sql = server.sql;
        fakeMariadb.createConnection = async () => recordingConnection();
    });

    afterEach(function () {
        fakeMariadb.createConnection = null;
        delete configEnv.INDEXER_DECODER_SCHEMA_VERIFY_ONLY;
    });

    it('issues CREATE DATABASE IF NOT EXISTS when the option is off, as before', async function () {
        await startup.verifyDecoderDatabase.call(indexer());
        assert.ok(sql.some(s => /^CREATE DATABASE IF NOT EXISTS `xchain_decoder`/.test(s)), JSON.stringify(sql));
    });

    for(const value of ['1', 'true']){
        it('verifies with a read and issues no CREATE when the option is ' + value + ' and the schema exists', async function () {
            configEnv.INDEXER_DECODER_SCHEMA_VERIFY_ONLY = value;
            await startup.verifyDecoderDatabase.call(indexer());
            assert.ok(sql.some(s => /information_schema\.schemata/i.test(s)), JSON.stringify(sql));
            assert.ok(sql.every(s => !/\b(CREATE|ALTER|DROP)\b/i.test(s)), JSON.stringify(sql));
            assert.deepStrictEqual(server.boot, ['schema_migrations']);
        });
    }

    it('fails fast naming the database, with no CREATE, when the option is on and the schema is missing', async function () {
        configEnv.INDEXER_DECODER_SCHEMA_VERIFY_ONLY = '1';
        server.schemaExists = false;
        await assert.rejects(startup.verifyDecoderDatabase.call(indexer()),
            err => err.message.includes('xchain_decoder') &&
                err.message.includes('INDEXER_DECODER_SCHEMA_VERIFY_ONLY'));
        assert.ok(sql.every(s => !/\bCREATE\b/i.test(s)), JSON.stringify(sql));
        assert.strictEqual(sql.length, 1, JSON.stringify(sql));
    });

    it('keeps the create-if-missing path for any other value', async function () {
        configEnv.INDEXER_DECODER_SCHEMA_VERIFY_ONLY = '0';
        server.schemaExists = false;
        await startup.verifyDecoderDatabase.call(indexer());
        assert.ok(sql.some(s => /^CREATE DATABASE/.test(s)), JSON.stringify(sql));
    });
});
