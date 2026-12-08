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
const family = require('../../../src/stats/families/swap.js');

const TABLES = [
    'blocks.sql', 'transactions.sql', 'actions.sql',
    'index_statuses.sql', 'index_coins.sql', 'index_tickers.sql',
    'swaps.sql', 'swap_statuses.sql', 'swap_edits.sql', 'swap_matches.sql',
    'stats_counts.sql', 'stats_members.sql'
];

function makeVenue(){
    const sql = makeMigrationDb(TABLES);
    const statements = [];
    const db = {
        async doQueryStrict(text, args){
            statements.push({ text, args: (args || []).slice() });
            const statement = sql.db.prepare(text);
            if(/^\s*(SELECT|WITH)\b/i.test(text))
                return statement.all(...(args || [])).map(row => Object.assign({}, row));
            statement.run(...(args || []));
            return [];
        }
    };
    return { db, sql, statements, reset(){ statements.length = 0; } };
}

function seedReferenceRows(venue){
    const statuses = [
        [1, 'valid'], [2, 'invalid'], [3, 'open'], [4, 'complete'], [5, 'mystery'],
        [6, 'cancelling'], [7, 'expiring'], [8, 'cancelled'], [9, 'expired']
    ];
    for(const [id, status] of statuses) venue.sql.insert('index_statuses', { id, status });
    venue.sql.insert('index_coins', { id: 1, coin: 'DOGE' });
    venue.sql.insert('index_coins', { id: 2, coin: 'LTC' });
    for(const [id, tick] of [[1, 'ALPHA'], [2, 'BETA'], [3, 'GAMMA'], [4, 'DELTA']])
        venue.sql.insert('index_tickers', { id, tick, block_index: 1 });
}

function makeSeeder(venue){
    const blocks = new Set();
    function action(actionIndex, blockIndex){
        if(!blocks.has(blockIndex)){
            blocks.add(blockIndex);
            venue.sql.insert('blocks', {
                id: blockIndex, block_index: blockIndex, block_time: 1700000000 + blockIndex
            });
        }
        venue.sql.insert('transactions', {
            tx_index: actionIndex, block_index: blockIndex, tx_hash_id: actionIndex
        });
        venue.sql.insert('actions', {
            action_index: actionIndex, block_index: blockIndex, tx_index: actionIndex,
            action_id: 1, action_format: 0
        });
    }
    function swap(actionIndex, blockIndex, options = {}){
        action(actionIndex, blockIndex);
        venue.sql.insert('swaps', {
            action_index: actionIndex,
            give_coin_id: options.giveCoin || 1,
            give_tick_id: options.giveTick == null ? 1 : options.giveTick,
            give_amount: '1',
            get_coin_id: options.getCoin || 1,
            get_tick_id: options.getTick == null ? 2 : options.getTick,
            get_amount: '1',
            give_ownership: 0,
            get_ownership: 0,
            status_id: options.createStatus || 1
        });
        if(options.latestStatus !== false)
            venue.sql.insert('swap_statuses', {
                action_index: actionIndex,
                swap_action_index: actionIndex,
                status_id: options.latestStatus || 3
            });
    }
    function status(actionIndex, blockIndex, swapActionIndex, statusId){
        action(actionIndex, blockIndex);
        venue.sql.insert('swap_statuses', {
            action_index: actionIndex, swap_action_index: swapActionIndex, status_id: statusId
        });
    }
    function edit(actionIndex, blockIndex, swapActionIndex){
        action(actionIndex, blockIndex);
        venue.sql.insert('swap_edits', {
            action_index: actionIndex, swap_action_index: swapActionIndex,
            expiration: 1800000000, status_id: 1
        });
    }
    function match(actionIndex, blockIndex, giveActionIndex, getActionIndex, options = {}){
        if(options.action !== false){
            action(actionIndex, blockIndex);
            if(options.transaction === false)
                venue.sql.db.prepare('DELETE FROM transactions WHERE tx_index=?').run(actionIndex);
        }
        venue.sql.insert('swap_matches', {
            action_index: actionIndex,
            give_action_index: giveActionIndex,
            give_coin_id: 1,
            give_tick_id: 1,
            give_amount: '1',
            get_action_index: getActionIndex,
            get_coin_id: 1,
            get_tick_id: 2,
            get_amount: '1',
            status_id: 1
        });
    }
    return { action, swap, status, edit, match };
}

function seedStory(venue, maxBlock){
    seedReferenceRows(venue);
    const seed = makeSeeder(venue);
    if(maxBlock >= 1) seed.swap(101, 1, { giveTick: 1, getTick: 2, latestStatus: 3 });
    if(maxBlock >= 2) seed.swap(201, 2, { giveTick: 2, getTick: 1, latestStatus: 3 });
    if(maxBlock >= 3){
        seed.swap(301, 3, { giveTick: 3, getTick: 4, createStatus: 2, latestStatus: 3 });
        seed.swap(302, 3, { giveTick: 1, getTick: 3, latestStatus: 5 });
    }
    if(maxBlock >= 4) seed.swap(401, 4, { giveTick: 1, getTick: 2, latestStatus: 6 });
    if(maxBlock >= 5){
        seed.status(501, 5, 101, 4);
        seed.edit(502, 5, 201);
    }
    if(maxBlock >= 6) seed.match(601, 6, 101, 201);
}

function snapshot(venue){
    const counts = venue.sql.rows(
        "SELECT scope, bucket, value FROM stats_counts WHERE scope!='meta' ORDER BY scope, bucket")
        .map(row => ({
            scope: row.scope,
            bucket: row.bucket,
            value: String(row.value)
        }));
    const members = venue.sql.rows(
        'SELECT scope, entity_id, state, buckets FROM stats_members ORDER BY scope, entity_id')
        .map(row => ({
            scope: row.scope,
            entity_id: String(row.entity_id),
            state: row.state,
            buckets: row.buckets
        }));
    return { counts, members };
}

async function refreshBlocks(venue, maxBlock){
    for(let block = 1; block <= maxBlock; block++){
        const keys = await family.collect(venue.db, block, block, { asOfBlock: block });
        await family.apply(venue.db, keys, { asOfBlock: block, direction: 1 });
    }
}

async function backfill(venue, block, limit = 2){
    let cursor = '0';
    for(let turns = 0; turns < 1000; turns++){
        const batch = await family.backfillBatch(venue.db, cursor, limit, { asOfBlock: block });
        await family.apply(venue.db, batch.keys, { asOfBlock: block, direction: 1, backfill: true });
        cursor = String(batch.nextCursor == null ? cursor : batch.nextCursor);
        if(batch.done) return;
    }
    throw new Error('swap backfill did not finish');
}

function purgeBlocks(venue, fromBlock){
    const actionSubquery = 'SELECT action_index FROM actions WHERE block_index>=' + Number(fromBlock);
    venue.sql.db.exec('DELETE FROM swap_statuses WHERE action_index IN (' + actionSubquery + ')');
    venue.sql.db.exec('DELETE FROM swap_edits WHERE action_index IN (' + actionSubquery + ')');
    venue.sql.db.exec('DELETE FROM swap_matches WHERE action_index IN (' + actionSubquery + ')');
    venue.sql.db.exec('DELETE FROM swaps WHERE action_index IN (' + actionSubquery + ')');
    venue.sql.db.exec('DELETE FROM actions WHERE block_index>=' + Number(fromBlock));
    venue.sql.db.exec('DELETE FROM transactions WHERE block_index>=' + Number(fromBlock));
    venue.sql.db.exec('DELETE FROM blocks WHERE block_index>=' + Number(fromBlock));
}

describe('swap stats family @regression @tier1', function(){
    it('makes block refresh equal backfill and folds both pair directions', async function(){
        const live = makeVenue();
        const fresh = makeVenue();
        try {
            seedStory(live, 6);
            seedStory(fresh, 6);
            await refreshBlocks(live, 6);
            await backfill(fresh, 6);
            assert.deepStrictEqual(snapshot(live), snapshot(fresh));

            const pair = live.sql.rows(
                'SELECT value, last_index FROM stats_counts WHERE scope=? AND bucket=?',
                ['swap_pair', 'DOGE\tALPHA\tDOGE\tBETA'])[0];
            assert.strictEqual(String(pair.value), '3');
            assert.strictEqual(String(pair.last_index), '401');
            assert.strictEqual(String(live.sql.rows(
                'SELECT value FROM stats_counts WHERE scope=? AND bucket=?',
                ['total', 'swap_matches'])[0].value), '1');
        }
        finally {
            live.sql.close();
            fresh.sql.close();
        }
    });

    it('recomputes a three-block rollback and restores the prior pair last index', async function(){
        const rolled = makeVenue();
        const shorter = makeVenue();
        try {
            seedStory(rolled, 6);
            seedStory(shorter, 3);
            await refreshBlocks(rolled, 6);
            const keys = await family.collect(rolled.db, 4, 6, { asOfBlock: 6, direction: -1 });
            assert.ok(keys.swaps.includes('201'), 'swap_edits writer refreshes its swap');
            assert.ok(keys.swaps.includes('401'), 'swap writer refreshes its swap');
            assert.ok(keys.matches.includes('601'), 'swap_matches writer refreshes its match');
            purgeBlocks(rolled, 4);
            await family.apply(rolled.db, keys, { asOfBlock: 3, direction: 1 });

            await backfill(shorter, 3);
            assert.deepStrictEqual(snapshot(rolled), snapshot(shorter));
            const pair = rolled.sql.rows(
                'SELECT value, last_index FROM stats_counts WHERE scope=? AND bucket=?',
                ['swap_pair', 'DOGE\tALPHA\tDOGE\tBETA'])[0];
            assert.strictEqual(String(pair.value), '2');
            assert.strictEqual(String(pair.last_index), '201');
            const first = rolled.sql.rows(
                'SELECT state FROM stats_members WHERE scope=? AND entity_id=?', ['swap', 101])[0];
            assert.strictEqual(first.state, 'open');
        }
        finally {
            rolled.sql.close();
            shorter.sql.close();
        }
    });

    it('maps every supported state plus invalid and unknown and excludes unjoined swaps', async function(){
        const venue = makeVenue();
        try {
            seedReferenceRows(venue);
            const seed = makeSeeder(venue);
            const cases = [
                [101, 3, 1, 'open'],
                [102, 6, 1, 'cancelling'],
                [103, 7, 1, 'expiring'],
                [104, 4, 1, 'complete'],
                [105, 8, 1, 'cancelled'],
                [106, 9, 1, 'expired'],
                [107, 3, 2, 'invalid'],
                [108, 5, 1, 'unknown']
            ];
            for(const [id, latestStatus, createStatus] of cases)
                seed.swap(id, 1, { createStatus, latestStatus });
            venue.sql.insert('swaps', {
                action_index: 999, give_coin_id: 1, give_tick_id: 1,
                get_coin_id: 1, get_tick_id: 2, give_ownership: 0, get_ownership: 0, status_id: 1
            });
            await family.apply(venue.db, {
                swaps: cases.map(row => row[0]).concat(999), matches: [], pairs: {}
            }, { asOfBlock: 1 });
            const states = venue.sql.rows(
                "SELECT state, COUNT(*) AS total FROM stats_members WHERE scope='swap' GROUP BY state ORDER BY state")
                .map(row => [row.state, Number(row.total)]);
            assert.deepStrictEqual(states, cases.map(row => row[3]).sort().map(state => [state, 1]));
            assert.strictEqual(venue.sql.rows(
                "SELECT COUNT(*) AS total FROM stats_members WHERE scope='swap' AND entity_id=999")[0].total, 0);
        }
        finally {
            venue.sql.close();
        }
    });

    it('counts a match joined to its action and block when its transaction row is missing', async function(){
        const venue = makeVenue();
        try {
            const seed = makeSeeder(venue);
            seed.match(701, 1, 101, 201, { transaction: false });
            assert.strictEqual(venue.sql.rows(
                'SELECT COUNT(*) AS total FROM actions WHERE action_index=?', [701])[0].total, 1);
            assert.strictEqual(venue.sql.rows(
                'SELECT COUNT(*) AS total FROM transactions WHERE tx_index=?', [701])[0].total, 0);

            await family.apply(venue.db, {
                swaps: [], matches: [701], pairs: {}
            }, { asOfBlock: 1 });
            assert.strictEqual(String(venue.sql.rows(
                'SELECT value FROM stats_counts WHERE scope=? AND bucket=?',
                ['total', 'swap_matches'])[0].value), '1');
        }
        finally {
            venue.sql.close();
        }
    });

    it('does not count a match whose action row is missing', async function(){
        const venue = makeVenue();
        try {
            const seed = makeSeeder(venue);
            seed.action(700, 1);
            seed.match(701, 1, 101, 201, { action: false });
            assert.strictEqual(venue.sql.rows(
                'SELECT COUNT(*) AS total FROM actions WHERE action_index=?', [701])[0].total, 0);

            await family.apply(venue.db, {
                swaps: [], matches: [701], pairs: {}
            }, { asOfBlock: 1 });
            assert.strictEqual(venue.sql.rows(
                "SELECT COUNT(*) AS total FROM stats_counts WHERE scope='total' AND bucket='swap_matches'")[0].total, 0);
        }
        finally {
            venue.sql.close();
        }
    });

    it('keeps the bulk refresh statement count fixed from 3 to 300 swaps', async function(){
        async function measured(size){
            const venue = makeVenue();
            try {
                seedReferenceRows(venue);
                const seed = makeSeeder(venue);
                const swaps = [];
                const pairs = {};
                for(let offset = 0; offset < size; offset++){
                    const id = 1000 + offset;
                    seed.swap(id, 1, {
                        giveTick: offset % 2 ? 2 : 1,
                        getTick: offset % 2 ? 1 : 2,
                        latestStatus: 3
                    });
                    swaps.push(id);
                    pairs[id] = {
                        give_coin_id: 1,
                        give_tick_id: offset % 2 ? 2 : 1,
                        get_coin_id: 1,
                        get_tick_id: offset % 2 ? 1 : 2
                    };
                }
                venue.reset();
                await family.apply(venue.db, { swaps, matches: [], pairs }, { asOfBlock: 1 });
                assert.ok(venue.statements.every(statement => !/\baction_index\s*=\s*\?/i.test(statement.text)));
                return venue.statements.length;
            }
            finally {
                venue.sql.close();
            }
        }
        assert.strictEqual(await measured(3), await measured(300));
    });
});
