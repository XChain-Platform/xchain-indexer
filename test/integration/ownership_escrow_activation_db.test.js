/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC, https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available; contact
 * legal@dankest.llc.
 *
 **********************************************************************
 * test/integration/ownership_escrow_activation_db.test.js
 *
 * Drives the ownership escrow activation reads and the escrow re-derive that stamps the
 * gate against a REAL MariaDB built from the product's own DDL: the live ownership offers
 * across orders, swaps and dispensers by latest status, the unpaid COINPAY commitments on
 * ownership orders, and the gate each tick ends with.
 *
 * Self-skips when TEST_DB_PASS is unset, matching the other DB-backed files here.
 */

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert  = require('assert');
const fs      = require('fs');
const path    = require('path');
const mariadb = require('mariadb');

const Database          = require('../../src/db');
const Utility           = require('../../src/utility.js');
const rederiveSql       = require('../../src/db/rollback/rederive.js');
const activation        = require('../../src/consensus/ownership_escrow_plan.js');
const { getTestConfig } = require('../fixtures/config');

const dbc = require('./setup/db-connection');
const { DB_HOST, DB_PORT, DB_USER, DB_PASS } = dbc;
const DB_NAME = dbc.scopedDbName(dbc.INDEXER_DB, dbc.fileKey(__filename));

const DDL_TABLES = ['orders', 'order_statuses', 'swaps', 'swap_statuses', 'dispensers',
    'dispenser_statuses', 'index_statuses', 'index_tickers', 'order_matches',
    'coinpay_obligations', 'coinpay_statuses', 'tokens', 'cross_chain_matches',
    'cross_chain_settlements'];

const splitSqlStatements   = (sql) => Database.prototype.splitSqlStatements.call(Database.prototype, sql);
const stripSqlLineComments = Database.prototype.stripSqlLineComments;

// Tick 1 OWN: open orders 10 and 60 with unpaid COINPAY matches, open swap 20,
// cancelling dispenser 30, and order 40 and dispenser 35 already terminal. Tick 2 ALT: expiring
// order 70 whose only match 16 has expired, gate stale at 99. Tick 3 GONE: no offer,
// gate stale at 55.
async function seed(conn){
    const statuses = ['open', 'cancelling', 'expiring', 'expired', 'pending_coinpay', 'complete'];
    for (let i = 0; i < statuses.length; i++)
        await conn.query('INSERT INTO index_statuses (id, status) VALUES (?, ?)', [i + 1, statuses[i]]);
    for (const [id, tick] of [[1, 'OWN'], [2, 'ALT'], [3, 'GONE']])
        await conn.query('INSERT INTO index_tickers (id, tick) VALUES (?, ?)', [id, tick]);
    for (const [idx, tick] of [[10, 1], [40, 1], [60, 1], [70, 2]])
        await conn.query('INSERT INTO orders (action_index, give_tick_id, give_ownership) VALUES (?, ?, 1)', [idx, tick]);
    for (const idx of [14, 15, 58])
        await conn.query('INSERT INTO orders (action_index, give_tick_id, give_ownership) VALUES (?, NULL, 0)', [idx]);
    await conn.query('INSERT INTO orders (action_index, give_tick_id, give_ownership) VALUES (50, 2, 0)');
    for (const row of [[10, 10, 1], [40, 40, 1], [41, 40, 4], [60, 60, 1], [70, 70, 3]])
        await conn.query('INSERT INTO order_statuses (action_index, order_action_index, status_id) VALUES (?, ?, ?)', row);
    await conn.query('INSERT INTO swaps (action_index, give_tick_id, give_ownership) VALUES (20, 1, 1)');
    await conn.query('INSERT INTO swap_statuses (action_index, swap_action_index, status_id) VALUES (20, 20, 1)');
    for (const idx of [30, 35])
        await conn.query('INSERT INTO dispensers (action_index, give_tick_id, give_ownership) VALUES (?, 1, 1)', [idx]);
    for (const row of [[30, 30, 1], [31, 30, 2], [35, 35, 1], [36, 35, 4]])
        await conn.query('INSERT INTO dispenser_statuses (action_index, dispenser_action_index, status_id) VALUES (?, ?, ?)', row);
    for (const row of [[15, 14, null, 10, 1, 5], [16, 15, null, 70, 2, 5],
                       [18, 50, 2, 10, 1, 5], [19, 58, null, 60, 1, 5]])
        await conn.query('INSERT INTO order_matches (action_index, give_action_index, give_coin_id, give_tick_id, get_action_index, get_coin_id, get_tick_id, settlement_type, status_id) VALUES (?, ?, 1, ?, ?, 1, ?, \'coinpay\', ?)', row);
    for (const idx of [15, 16, 18, 19])
        await conn.query('INSERT INTO coinpay_obligations (action_index, payer_address_id, payee_address_id, coin_id, coin_amount, expiration, block_index) VALUES (?, 1, 2, 1, \'1\', 2000, 10)', [idx]);
    for (const row of [[15, 15, 5], [16, 16, 5], [17, 16, 4], [18, 18, 5], [19, 19, 5]])
        await conn.query('INSERT INTO coinpay_statuses (action_index, coinpay_action_index, status_id) VALUES (?, ?, ?)', row);
    for (const [tick, escrow] of [[1, null], [2, 99], [3, 55]])
        await conn.query('INSERT INTO tokens (tick_id, escrow_action_index) VALUES (?, ?)', [tick, escrow]);
    const crossSql = `INSERT INTO cross_chain_matches
        (match_id, snapshot_block, network, a_chain, a_action_index, a_kind, a_tick,
         a_amount, a_ownership, a_payout_addr, b_chain, b_action_index, b_kind, b_tick,
         b_amount, b_ownership, b_payout_addr, effective_time, admit_block_btc,
         validator_signatures, status)
        VALUES (?, 100, 'regtest', 'BTC', ?, 'swap', 'OWN', '1', 1, 'buyer',
                'LTC', 500, 'swap', 'ALT', '1', 0, 'seller', 100, 100, '[]', 'finalized')`;
    await conn.query(crossSql, ['m-live', 20]);
    await conn.query(crossSql, ['m-settled', 30]);
    await conn.query(`INSERT INTO cross_chain_settlements
        (action_index, match_id, local_action_index, block_index)
        VALUES (800, 'm-settled', 30, 400)`);
}

function activationActions(db){
    const injected = [];
    let next = 1000;
    const offerStatus = {
        ORDER_EXPIRE: ['order_statuses', 'order_action_index'],
        SWAP_EXPIRE: ['swap_statuses', 'swap_action_index'],
        DISPENSER_EXPIRE: ['dispenser_statuses', 'dispenser_action_index']
    };
    const actions = { processAction: async (name, params, data) => {
        const idx = Number(data['ACTION_INDEX']);
        injected.push([name, idx]);
        if(name === 'COINPAY_EXPIRE')
            return await db.doQuery('INSERT INTO coinpay_statuses (action_index, coinpay_action_index, status_id) VALUES (?, ?, 4)', [++next, idx]);
        const target = offerStatus[name];
        if(!target) throw new Error('unexpected activation action ' + name);
        await db.doQuery(`INSERT INTO ${target[0]} (action_index, ${target[1]}, status_id) VALUES (?, ?, 4)`, [++next, idx]);
    } };
    return { actions, injected };
}

describe('ownership escrow activation reads against MariaDB @integration', function () {
    const ctx = {};

    before(async function () {
        if (process.env.TEST_DB_PASS === undefined) this.skip();
        ctx.admin = await mariadb.createConnection({ host: DB_HOST, port: DB_PORT, user: DB_USER,
                                                     password: DB_PASS, multipleStatements: true });
        await ctx.admin.query('DROP DATABASE IF EXISTS ' + DB_NAME + '; CREATE DATABASE ' + DB_NAME + ';');
        ctx.conn = await mariadb.createConnection({ host: DB_HOST, port: DB_PORT, user: DB_USER,
                                                    password: DB_PASS, database: DB_NAME });
        for (const table of DDL_TABLES) {
            const ddl = fs.readFileSync(path.join(__dirname, '../../src/sql/' + table + '.sql'), 'utf8');
            for (const stmt of splitSqlStatements(stripSqlLineComments(ddl))) await ctx.conn.query(stmt);
        }
        await seed(ctx.conn);
        ctx.db = new Database(DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASS, { config: getTestConfig(), util: new Utility() });
    });

    after(async function () {
        if (ctx.db) await ctx.db.pool.end();
        if (ctx.conn) await ctx.conn.end();
        if (ctx.admin) {
            await ctx.admin.query('DROP DATABASE IF EXISTS ' + DB_NAME);
            await ctx.admin.end();
        }
    });

    it('lists only offers whose latest status is live, in action-index order', async function () {
        assert.deepStrictEqual(await ctx.db.getLiveOwnershipOffers(), [
            { tick: 'OWN', offer_type: 'order', action_index: 10 },
            { tick: 'OWN', offer_type: 'swap', action_index: 20 },
            { tick: 'OWN', offer_type: 'dispenser', action_index: 30 },
            { tick: 'OWN', offer_type: 'order', action_index: 60 },
            { tick: 'ALT', offer_type: 'order', action_index: 70 },
        ]);
    });

    it('lists only ownership orders whose latest COINPAY status is still pending', async function () {
        assert.deepStrictEqual(await ctx.db.getPendingOwnershipCoinpayCommitments(), [
            { tick: 'OWN', offer_action_index: 10, commitment_index: '15',
                commitment_type: 'coinpay', ambiguous_role: false },
            { tick: 'OWN', offer_action_index: 10, commitment_index: '18',
                commitment_type: 'coinpay', ambiguous_role: true },
            { tick: 'OWN', offer_action_index: 60, commitment_index: '19',
                commitment_type: 'coinpay', ambiguous_role: false },
        ]);
    });

    it('returns numeric pending obligation action indexes from the product query', async function () {
        assert.deepStrictEqual(await ctx.db.getPendingCoinpayObligationsByOrder(60), [19]);
    });

    it('lists an unsettled finalized ownership cross-chain commitment from the mirror read', async function () {
        assert.deepStrictEqual(await ctx.db.getPendingOwnershipCrossChainCommitments(1000, 500), [
            { offer_action_index: 20, commitment_index: 'm-live', commitment_type: 'cross_chain' },
        ]);
    });

    it('stamps each gate on the lowest live offer and clears a gate with none', async function () {
        await rederiveSql.rederiveTokenEscrow(ctx.db);
        const rows = await ctx.conn.query('SELECT tick_id, escrow_action_index FROM tokens ORDER BY tick_id');
        assert.deepStrictEqual(rows.map(r => [Number(r.tick_id), r.escrow_action_index === null ? null : Number(r.escrow_action_index)]),
            [[1, 10], [2, 70], [3, null]]);
    });

    it('reconciles a losing pending payment through the MariaDB obligation shape', async function () {
        await ctx.conn.query('INSERT INTO coinpay_statuses (action_index, coinpay_action_index, status_id) VALUES (900, 18, 4)');
        ctx.db.getTokenInfo = async tick => ({ TICK: tick, OWNER: 'owner' });
        ctx.db.getOrderInfo = async (coin, idx) => ({ ACTION_INDEX: idx, SOURCE: 'owner', ORDER_STATUS: 'open' });
        ctx.db.getSwapInfo = async (coin, idx) => ({ ACTION_INDEX: idx, SOURCE: 'owner', SWAP_STATUS: 'open' });
        ctx.db.getDispenserInfo = async (coin, idx) => ({ ACTION_INDEX: idx, SOURCE: 'owner', DISPENSER_STATUS: 'open' });
        const run = activationActions(ctx.db);
        await activation.reconcileOwnershipEscrowAtActivation(
            run.actions, ctx.db, ctx.db.config, 0, 1000);
        assert.deepStrictEqual(run.injected, [
            ['SWAP_EXPIRE', 20], ['DISPENSER_EXPIRE', 30],
            ['COINPAY_EXPIRE', 19], ['ORDER_EXPIRE', 60]
        ]);
        const pending = await ctx.db.getPendingCoinpayObligationsByOrder(60);
        assert.deepStrictEqual(pending, []);
        const gateRow = await ctx.conn.query('SELECT escrow_action_index FROM tokens WHERE tick_id=1');
        assert.strictEqual(Number(gateRow[0].escrow_action_index), 10);
    });
});
