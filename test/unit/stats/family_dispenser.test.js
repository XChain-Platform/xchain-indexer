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
 *********************************************************************/

'use strict';

const assert = require('assert');

const { makeMigrationDb } = require('../../helpers/sqlMigrationDb');
const engine = require('../../../src/stats/engine.js');
const dispenser = require('../../../src/stats/families/dispenser.js');

const TABLES = [
    'blocks.sql', 'actions.sql', 'index_statuses.sql', 'index_coins.sql', 'index_tickers.sql',
    'dispensers.sql', 'dispenses.sql', 'dispenser_statuses.sql', 'dispenser_edits.sql',
    'stats_counts.sql', 'stats_dispenser.sql'
];

const FAMILY = Object.assign({ name: 'dispenser' }, dispenser);
const CTX = { coin: 'TBTC', network: 'testnet', families: [FAMILY] };

function makeVenue(){
    const sql = makeMigrationDb(TABLES);
    let statements = 0;
    const calls = [];
    const db = {
        async doQueryStrict(text, args){
            statements += 1;
            calls.push({ text, args: (args || []).slice() });
            const statement = sql.db.prepare(text);
            if(/^\s*(SELECT|WITH)\b/i.test(text))
                return statement.all(...(args || [])).map(row => Object.assign({}, row));
            statement.run(...(args || []));
            return [];
        }
    };
    seedLookups(sql);
    return { db, sql, calls, statements: () => statements, reset(){ statements = 0; calls.length = 0; } };
}

function seedLookups(sql){
    ['valid', 'invalid', 'open', 'cancelled'].forEach((status, index) =>
        sql.insert('index_statuses', { id: index + 1, status }));
    sql.insert('index_coins', { id: 1, coin: 'tBtC' });
    sql.insert('index_coins', { id: 2, coin: 'TDOGE' });
    sql.insert('index_tickers', { id: 1, tick: 'PAY', block_index: 1 });
}

function action(sql, actionIndex, blockIndex){
    sql.insert('actions', { action_index: actionIndex, block_index: blockIndex, action_id: 1 });
}

function status(sql, actionIndex, dispenserIndex, statusId){
    action(sql, actionIndex, Math.floor(actionIndex / 100));
    sql.insert('dispenser_statuses', {
        action_index: actionIndex, dispenser_action_index: dispenserIndex, status_id: statusId
    });
}

function addDispenser(sql, row){
    action(sql, row.action_index, row.block_index);
    sql.insert('dispensers', {
        action_index: row.action_index,
        give_escrow: row.give_escrow,
        give_ownership: row.give_ownership || 0,
        get_coin_id: row.get_coin_id || 1,
        get_tick_id: row.get_tick_id == null ? null : row.get_tick_id,
        get_amount: row.get_amount,
        fiat_id: row.fiat_id == null ? null : row.fiat_id,
        status_id: row.status_id
    });
}

function addDispense(sql, actionIndex, dispenserIndex, blockIndex, statusId){
    action(sql, actionIndex, blockIndex);
    sql.insert('dispenses', {
        action_index: actionIndex, dispenser_action_index: dispenserIndex, status_id: statusId
    });
}

function addBlock(venue, blockIndex){
    const sql = venue.sql;
    sql.insert('blocks', { block_index: blockIndex, block_time: blockIndex * 1000 });
    if(blockIndex === 1){
        addDispenser(sql, {
            action_index: 100, block_index: 1, give_escrow: '100.123456789012345678',
            get_amount: '0.000000010000000000', status_id: 1
        });
        sql.insert('dispenser_statuses', {
            action_index: 100, dispenser_action_index: 100, status_id: 3
        });
        addDispenser(sql, {
            action_index: 110, block_index: 1, give_escrow: '50', get_amount: '1', status_id: 2
        });
        action(sql, 111, 1);
        sql.insert('dispenser_statuses', {
            action_index: 111, dispenser_action_index: 110, status_id: 3
        });
        addDispenser(sql, {
            action_index: 120, block_index: 1, give_escrow: null, give_ownership: 1,
            get_amount: '2', status_id: 1
        });
        sql.insert('dispenser_statuses', {
            action_index: 120, dispenser_action_index: 120, status_id: 3
        });
    }
    if(blockIndex === 2) addDispense(sql, 200, 100, 2, 1);
    if(blockIndex === 3){
        action(sql, 300, 3);
        sql.insert('dispenser_edits', {
            action_index: 300, dispenser_action_index: 100,
            give_escrow: '5.5', status_id: 1
        });
        addDispense(sql, 310, 100, 3, 1);
    }
    if(blockIndex === 4){
        addDispenser(sql, {
            action_index: 400, block_index: 4, give_escrow: '9', get_amount: '4',
            get_tick_id: 1, status_id: 1
        });
    }
    if(blockIndex === 5) status(sql, 500, 100, 4);
    if(blockIndex === 6) addDispense(sql, 600, 100, 6, 2);
}

function seedReady(venue){
    venue.sql.insert('stats_counts', {
        scope: 'meta', bucket: 'dispenser.ready', value: 1, last_index: 0, updated_block: 0
    });
}

async function buildLive(lastBlock){
    const venue = makeVenue();
    seedReady(venue);
    for(let block = 1; block <= lastBlock; block++){
        addBlock(venue, block);
        await engine.refreshForBlock(venue.db, block, CTX);
    }
    return venue;
}

async function buildBackfill(lastBlock){
    const venue = makeVenue();
    for(let block = 1; block <= lastBlock; block++) addBlock(venue, block);
    process.env.XCHAIN_STATS_BACKFILL_BATCH = '2';
    try {
        await engine.refreshForBlock(venue.db, lastBlock, CTX);
    } finally {
        delete process.env.XCHAIN_STATS_BACKFILL_BATCH;
    }
    return venue;
}

function dispenserRows(venue){
    return venue.sql.rows(
        'SELECT dispenser_action_index, status, tries, valid, last_time, stock_num, lot_num ' +
        'FROM stats_dispenser ORDER BY dispenser_action_index'
    ).map(row => Object.fromEntries(Object.entries(row).map(([key, value]) =>
        [key, value == null ? null : String(value)])));
}

function countRows(venue){
    return venue.sql.rows(
        "SELECT scope, bucket, value FROM stats_counts WHERE scope IN ('dispenser_status','total') " +
        'ORDER BY scope, bucket'
    ).map(row => ({ scope: row.scope, bucket: row.bucket, value: String(row.value) }));
}

function snapshot(venue){
    return { dispensers: dispenserRows(venue), counts: countRows(venue) };
}

function purgeFromBlock(venue, blockIndex){
    const firstAction = blockIndex * 100;
    for(const table of ['dispenses', 'dispenser_statuses', 'dispenser_edits', 'dispensers'])
        venue.sql.db.prepare('DELETE FROM ' + table + ' WHERE action_index >= ?').run(firstAction);
    venue.sql.db.prepare('DELETE FROM actions WHERE block_index >= ?').run(blockIndex);
    venue.sql.db.prepare('DELETE FROM blocks WHERE block_index >= ?').run(blockIndex);
}

describe('dispenser stats family @regression @tier1', function(){
    it('makes block refresh equal backfill and pins status, amount and ownership rules', async function(){
        const live = await buildLive(6);
        const backfill = await buildBackfill(6);
        assert.deepStrictEqual(snapshot(live), snapshot(backfill));

        const rows = dispenserRows(live);
        assert.deepStrictEqual(rows.map(row => [row.dispenser_action_index, row.status]), [
            ['100', 'cancelled'], ['110', 'invalid'], ['120', 'open'], ['400', 'unknown']
        ]);
        assert.deepStrictEqual(rows[0], {
            dispenser_action_index: '100', status: 'cancelled', tries: '3', valid: '2',
            last_time: '6000', stock_num: String(Number('100.123456789012345678')),
            lot_num: String(Number('0.000000010000000000'))
        });
        assert.strictEqual(rows[1].stock_num, null, 'invalid create stays invalid despite its open status row');
        assert.strictEqual(rows[1].lot_num, null);
        assert.strictEqual(rows[2].stock_num, null, 'ownership dispenser has no stock');
        assert.strictEqual(rows[2].lot_num, null, 'ownership dispenser has no lot');
        assert.strictEqual(rows[3].status, 'unknown', 'valid create without a status row is unknown');
        assert.ok(live.calls.some(call => call.args.includes('100.123456789012345678')),
            'stock reaches SQL as an exact decimal string');
        assert.ok(live.calls.some(call => call.args.includes('0.000000010000000000')),
            'lot reaches SQL as an exact decimal string');
        assert.deepStrictEqual(countRows(live), [
            { scope: 'dispenser_status', bucket: 'cancelled', value: '1' },
            { scope: 'dispenser_status', bucket: 'invalid', value: '1' },
            { scope: 'dispenser_status', bucket: 'open', value: '1' },
            { scope: 'dispenser_status', bucket: 'unknown', value: '1' },
            { scope: 'total', bucket: 'dispensers', value: '4' },
            { scope: 'total', bucket: 'dispensers_valid', value: '3' }
        ]);
        live.sql.close();
        backfill.sql.close();
    });

    it('rolls back status and newest dispense deltas to the shorter-chain backfill', async function(){
        const live = await buildLive(6);
        const collected = await engine.collectRange(live.db, 4, 6, CTX);
        purgeFromBlock(live, 4);
        await engine.applyRollback(live.db, collected, 3, CTX);
        const shorter = await buildBackfill(3);
        assert.deepStrictEqual(snapshot(live), snapshot(shorter));
        assert.deepStrictEqual(dispenserRows(live)[0], {
            dispenser_action_index: '100', status: 'open', tries: '2', valid: '2',
            last_time: '3000', stock_num: String(Number('100.123456789012345678')),
            lot_num: String(Number('0.000000010000000000'))
        });
        live.sql.close();
        shorter.sql.close();
    });

    it('keeps refresh statement count constant from 3 to 300 dispensers', async function(){
        async function measured(size){
            const venue = makeVenue();
            venue.sql.insert('blocks', { block_index: 10, block_time: 10000 });
            seedReady(venue);
            for(let offset = 0; offset < size; offset++){
                const index = 1000 + offset;
                addDispenser(venue.sql, {
                    action_index: index, block_index: 10, give_escrow: '1', get_amount: '1', status_id: 1
                });
                venue.sql.insert('dispenser_statuses', {
                    action_index: index, dispenser_action_index: index, status_id: 3
                });
            }
            venue.reset();
            await engine.refreshForBlock(venue.db, 10, CTX);
            const count = venue.statements();
            venue.sql.close();
            return count;
        }
        assert.strictEqual(await measured(3), await measured(300));
    });
});
