'use strict';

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
 ********************************************************************/

const assert = require('assert');
const Database = require('../../../../src/db');
const Utility = require('../../../../src/utility.js');
const readSql = require('../../../../src/db/rollback/read_phase.js');
const rollbackReads = require('../../../../src/rollback/read_phase.js');
const { getTestConfig } = require('../../../fixtures/config.js');
const { makeMigrationDb } = require('../../../helpers/sqlMigrationDb.js');

const TABLES = [
    'actions.sql', 'transactions.sql', 'issues.sql',
    'index_tickers.sql', 'index_addresses.sql', 'index_statuses.sql', 'tokens.sql',
];

function seed(sql){
    sql.insert('index_tickers', { id: 1, tick: 'TOKEN' });
    sql.insert('index_addresses', { id: 1, address: 'seller' });
    sql.insert('index_addresses', { id: 2, address: 'buyer' });
    sql.insert('index_statuses', { id: 1, status: 'valid' });
    sql.insert('transactions', { tx_index: 1, block_index: 1, tx_hash_id: 1, source_id: 1 });
    sql.insert('actions', { action_index: 10, block_index: 1, tx_index: 1, action_id: 1, source_id: 1 });
    sql.insert('actions', { action_index: 20, block_index: 100, tx_index: null, action_id: 1, source_id: 1 });
    sql.insert('issues', { action_index: 10, tick_id: 1, decimals: '0', status_id: 1 });
    sql.insert('issues', { action_index: 20, tick_id: 1, transfer_id: 2, status_id: 1 });
    sql.insert('tokens', { id: 1, tick_id: 1, action_index: 10, last_action_index: 20,
        supply: '0', owner_id: 1 });
}

function replayDb(network){
    const sql = makeMigrationDb(TABLES);
    seed(sql);
    const config = getTestConfig();
    config.NETWORK = network;
    config.COIN = 'BTC';
    const db = Object.create(Database.prototype);
    db.config = config;
    db.blockIndex = 100;
    db.util = new Utility(config);
    db.createTicker = async tick => db.util.isNull(tick) ? null : 1;
    db.createAddress = async address => db.util.isNull(address) ? null : (address === 'buyer' ? 2 : 1);
    db.getTokenSupply = async () => '0';
    db.doQuery = async (query, args) => {
        if(/FROM xbridges/.test(query)) return [];
        const statement = sql.db.prepare(query);
        return /^\s*SELECT/i.test(query)
            ? statement.all(...(args || [])).map(row => Object.assign({}, row))
            : statement.run(...(args || []).map(value => value === undefined ? null : value));
    };
    return { db, sql };
}

async function rollbackEntities(world, network){
    world.db.config.NETWORK = network;
    world.db.util.resetLists();
    const context = {
        config: world.db.config,
        dataTables: ['issues'],
        indexerView: { doQueryStrict: async (query, args) => world.sql.rows(query, args) },
        util: world.db.util,
        absorbEntityRow: rollbackReads.absorbEntityRow,
    };
    return rollbackReads.collectAffectedEntities.call(context, 20, 100);
}

describe('ISSUE replay includes ownership rows without transactions @regression @consensus', function () {
    it('keeps the seller below the gate and returns the buyer above it', async function () {
        const before = replayDb('mainnet');
        const after = replayDb('regtest');
        try {
            assert.strictEqual((await before.db.getTokenInfo('TOKEN', 100, null, { supply: false })).OWNER, 'seller');
            assert.strictEqual((await after.db.getTokenInfo('TOKEN', 100, null, { supply: false })).OWNER, 'buyer');
            assert.strictEqual((await after.db.getTokenInfo('TOKEN', null, null, { supply: false })).OWNER, 'buyer');
        } finally {
            before.sql.close();
            after.sql.close();
        }
    });

    it('keeps block and action as-of reads before the transfer on the seller', async function () {
        const world = replayDb('regtest');
        try {
            assert.strictEqual((await world.db.getTokenInfo('TOKEN', 99, null, { supply: false })).OWNER, 'seller');
            assert.strictEqual((await world.db.getTokenInfo('TOKEN', 100, 20, { supply: false })).OWNER, 'seller');
        } finally {
            world.sql.close();
        }
    });

    it('makes rollback collect the tick and action source only above the gate', function () {
        const world = replayDb('regtest');
        try {
            const legacy = readSql.entityQueryForTransferTables('issues', false);
            const active = readSql.entityQueryForTransferTables('issues', true);
            assert.deepStrictEqual(world.sql.rows(legacy, [20]), []);
            assert.deepStrictEqual(world.sql.rows(active, [20]), [
                { tick: 'TOKEN', address: 'seller', address2: 'buyer', address3: null },
            ]);
        } finally {
            world.sql.close();
        }
    });

    it('selects the gated rollback query from the rollback height', async function () {
        const world = replayDb('regtest');
        try {
            const active = await rollbackEntities(world, 'regtest');
            const legacy = await rollbackEntities(world, 'mainnet');
            assert.deepStrictEqual(active.tickers, ['TOKEN']);
            assert.deepStrictEqual(active.addresses.seller, ['TOKEN']);
            assert.deepStrictEqual(active.addresses.buyer, ['TOKEN']);
            assert.deepStrictEqual(legacy.tickers, []);
        } finally {
            world.sql.close();
        }
    });

    it('rebuilds from an explicit surviving tip when the process height is unset', async function () {
        const world = replayDb('regtest');
        try {
            world.db.blockIndex = null;
            await world.db.updateTokens(['TOKEN'], true);
            assert.strictEqual(world.sql.rows('SELECT owner_id FROM tokens')[0].owner_id, 1);
            await world.db.updateTokens(['TOKEN'], true, 199);
            const rebuilt = world.sql.rows('SELECT owner_id, last_action_index FROM tokens')[0];
            assert.deepStrictEqual(rebuilt, { owner_id: 2, last_action_index: 20 });
        } finally {
            world.sql.close();
        }
    });
});
