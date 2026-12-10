/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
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
 * Execute getlatestanchor's production statement against MariaDB.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');

const Database = require('../../src/db');
const stringifyQueryPlan = require('../helpers/query_plan/stringify.js');
const {
    LATEST_ANCHOR_SQL,
    buildLatestAnchorResponse
} = require('../../src/actions/anchor/anchor_action_query.js');

const DB_HOST = process.env.TEST_DB_HOST || '127.0.0.1';
const DB_PORT = parseInt(process.env.TEST_DB_PORT) || 3306;
const DB_USER = process.env.TEST_DB_USER || 'root';
const DB_PASS = process.env.TEST_DB_PASS;
const DB_NAME = process.env.TEST_LATEST_ANCHOR_DB || 'xchain_test_latest_anchor';

const SQL_DIR = path.join(__dirname, '../../src/sql');
const stripSqlLineComments = Database.prototype.stripSqlLineComments;
const SCHEMA = [
    'index_statuses.sql', 'index_transactions.sql', 'transactions.sql',
    'actions.sql', 'anchor_actions.sql', 'blocks.sql'
].map(file => stripSqlLineComments(fs.readFileSync(path.join(SQL_DIR, file), 'utf8')))
    .join('\n');

let admin;
let pool;

async function setupDatabase() {
    if (!DB_PASS) this.skip();
    admin = await mariadb.createConnection({
        host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASS,
        multipleStatements: true
    });
    await admin.query('DROP DATABASE IF EXISTS ' + DB_NAME + '; CREATE DATABASE ' + DB_NAME + ';');
    await admin.query('USE ' + DB_NAME + '; ' + SCHEMA);
    pool = mariadb.createPool({
        host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASS,
        database: DB_NAME, connectionLimit: 3, insertIdAsNumber: true
    });
}

async function closeDatabase() {
    if (pool) await pool.end();
    if (admin) await admin.end();
    pool = null;
    admin = null;
}

async function conn(fn) {
    const connection = await pool.getConnection();
    try {
        return await fn(connection);
    } finally {
        connection.release();
    }
}

async function reset() {
    await conn(async connection => {
        for (const table of [
            'anchor_actions', 'actions', 'transactions', 'index_transactions',
            'index_statuses', 'blocks'
        ]) await connection.query('DELETE FROM ' + table);
    });
}

async function statusId(status) {
    return conn(async connection => {
        await connection.query('INSERT IGNORE INTO index_statuses (status) VALUES (?)', [status]);
        const rows = await connection.query(
            'SELECT id FROM index_statuses WHERE status = ?', [status]);
        return Number(rows[0].id);
    });
}

async function insertCandidate({ actionIndex, dogeBlock, blockTime, hash, network = 'regtest',
                                 version = 0, chain = 'BTC', status = 'valid' }) {
    const txIndex = actionIndex;
    const status_id = await statusId(status);
    await conn(async connection => {
        let txHash = await connection.query(
            'INSERT INTO index_transactions (hash) VALUES (?)', [hash]);
        await connection.query(
            'INSERT INTO transactions (tx_index, block_index, tx_hash_id) VALUES (?, ?, ?)',
            [txIndex, dogeBlock, Number(txHash.insertId)]);
        await connection.query(
            `INSERT INTO actions (action_index, block_index, tx_index, action_id, action_format)
             VALUES (?, ?, ?, 1, 1)`,
            [actionIndex, dogeBlock, txIndex]);
        await connection.query(
            `INSERT INTO anchor_actions
                 (action_index, section_index, version, chain, network, block_index,
                  checkpoint_seq, status_id, block_index_doge)
             VALUES (?, 0, ?, ?, ?, 1, ?, ?, ?)`,
            [actionIndex, version, chain, network, actionIndex, status_id, dogeBlock]);
        await connection.query(
            'INSERT INTO blocks (block_index, block_time) VALUES (?, ?)',
            [dogeBlock, blockTime]);
    });
}

async function latest(network) {
    return conn(connection => connection.query(LATEST_ANCHOR_SQL, [network]));
}

describe('getlatestanchor against MariaDB @tier3', function () {
    this.timeout(60000);

    before(setupDatabase);
    after(closeDatabase);
    beforeEach(reset);

    it('returns the newest valid or unverified checkpoint section for the requested network', async function () {
        await insertCandidate({
            actionIndex: 1, dogeBlock: 100, blockTime: 1700000100,
            hash: '11'.repeat(32), status: 'valid'
        });
        await insertCandidate({
            actionIndex: 2, dogeBlock: 110, blockTime: 1700000110,
            hash: '22'.repeat(32), status: 'unverified'
        });
        await insertCandidate({
            actionIndex: 3, dogeBlock: 120, blockTime: 1700000120,
            hash: '33'.repeat(32), status: 'invalid: signatures'
        });
        await insertCandidate({
            actionIndex: 4, dogeBlock: 130, blockTime: 1700000130,
            hash: '44'.repeat(32), version: 1
        });
        await insertCandidate({
            actionIndex: 5, dogeBlock: 140, blockTime: 1700000140,
            hash: '55'.repeat(32), network: 'testnet'
        });
        await insertCandidate({
            actionIndex: 6, dogeBlock: 150, blockTime: 1700000150,
            hash: '66'.repeat(32), version: 3
        });
        await insertCandidate({
            actionIndex: 7, dogeBlock: 160, blockTime: 1700000160,
            hash: '77'.repeat(32), version: 3, chain: null
        });

        const rows = await latest('regtest');
        assert.strictEqual(rows.length, 1);
        assert.deepStrictEqual(buildLatestAnchorResponse('regtest', rows), {
            exists: true,
            network: 'regtest',
            tx_hash: '66'.repeat(32),
            block_index_doge: 150,
            block_time: 1700000150,
            status: 'valid'
        });
    });

    it('returns a chain-bearing v3 section when no v0 section exists', async function () {
        await insertCandidate({
            actionIndex: 1, dogeBlock: 100, blockTime: 1700000100,
            hash: '11'.repeat(32), version: 3
        });
        assert.deepStrictEqual(buildLatestAnchorResponse('regtest', await latest('regtest')), {
            exists: true,
            network: 'regtest',
            tx_hash: '11'.repeat(32),
            block_index_doge: 100,
            block_time: 1700000100,
            status: 'valid'
        });
    });

    it('returns no row when the network has only invalid anchors', async function () {
        await insertCandidate({
            actionIndex: 1, dogeBlock: 100, blockTime: 1700000100,
            hash: '11'.repeat(32), status: 'invalid: quorum'
        });
        assert.deepStrictEqual(await latest('regtest'), []);
    });

    it('plans the ordered scan on idx_anchor_block_doge', async function () {
        // A one-row anchor_actions is a system table, so the planner reports no
        // key; several candidates make it a real table with an ordering choice.
        for (let i = 1; i <= 6; i++) {
            await insertCandidate({
                actionIndex: i, dogeBlock: 100 + i * 10, blockTime: 1700000000 + i * 10,
                hash: String(i).repeat(64), version: i > 3 ? 3 : 0
            });
        }
        const plan = await conn(connection =>
            connection.query('EXPLAIN ' + LATEST_ANCHOR_SQL, ['regtest']));
        const anchorStep = plan.find(step => step.table === 'a');
        assert.ok(anchorStep, stringifyQueryPlan(plan));
        assert.strictEqual(anchorStep.key, 'idx_anchor_block_doge', stringifyQueryPlan(plan));
        assert.ok(!/filesort|temporary/i.test(anchorStep.Extra || ''), stringifyQueryPlan(plan));
    });
});
