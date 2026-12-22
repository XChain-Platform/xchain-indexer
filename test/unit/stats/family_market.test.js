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
const sinon = require('sinon');

const { makeMigrationDb } = require('../../helpers/sqlMigrationDb.js');
const decimal = require('../../../src/stats/decimal.js');
const market = require('../../../src/stats/families/market.js');
const ledgerChecks = require('../../../src/db/database/ledger_checks.js');

function makeVenue(){
    const sql = makeMigrationDb([
        'markets.sql', 'actions.sql', 'orders.sql', 'index_statuses.sql',
        'stats_market.sql', 'stats_counts.sql'
    ]);
    const calls = [];
    const db = {
        async doQueryStrict(statement, args){
            calls.push({ statement, args: args || [] });
            const prepared = sql.db.prepare(statement);
            if(/^\s*(SELECT|WITH)\b/i.test(statement))
                return prepared.all(...(args || [])).map(row => Object.assign({}, row));
            prepared.run(...(args || []));
            return [];
        }
    };
    return { db, sql, calls, reset(){ calls.length = 0; }, close(){ sql.close(); } };
}

function sourceRow(id, values){
    return Object.assign({
        id,
        tick1_id: id * 2,
        tick2_id: id * 2 + 1,
        tick1_24hr_volume: '0',
        tick2_price: '0',
        tick2_24hr_change: '0',
        tick2_24hr_volume: '0'
    }, values || {});
}

function insertMarket(venue, id, values){
    venue.sql.insert('markets', sourceRow(id, values));
}

function upsertMarketDump(venue, rows){
    const update = venue.sql.db.prepare(
        `UPDATE markets
         SET tick1_24hr_volume=?, tick2_price=?, tick2_24hr_change=?, tick2_24hr_volume=?
         WHERE tick1_id=? AND tick2_id=?`
    );
    for(const values of rows){
        const row = sourceRow(0, values);
        const result = update.run(
            row.tick1_24hr_volume, row.tick2_price, row.tick2_24hr_change,
            row.tick2_24hr_volume, row.tick1_id, row.tick2_id
        );
        if(result.changes === 0) insertMarket(venue, values.id, values);
    }
}

function statsRows(venue){
    return venue.sql.rows('SELECT * FROM stats_market ORDER BY market_id');
}

function counts(venue){
    return new Map(venue.sql.rows(
        "SELECT bucket, value FROM stats_counts WHERE scope='total' ORDER BY bucket"
    ).map(row => [row.bucket, decimal.toFixed18(row.value)]));
}

describe('market stats family @regression @tier1', function(){
    afterEach(function(){
        sinon.restore();
    });

    it('stores the explorer orientation, exact exponent price, and native-side volumes', async function(){
        const venue = makeVenue();
        try {
            insertMarket(venue, 1, {
                tick1_id: 11, tick2_id: 12,
                tick1_24hr_volume: '7.25', tick2_24hr_volume: '8.5',
                tick2_price: '2e-10', tick2_24hr_change: '-3.5'
            });
            insertMarket(venue, 2, {
                tick1_id: 0, tick2_id: 12,
                tick1_24hr_volume: '4.25', tick2_24hr_volume: '9',
                tick2_price: '2', tick2_24hr_change: '1.25'
            });
            insertMarket(venue, 3, {
                tick1_id: 13, tick2_id: 0,
                tick1_24hr_volume: '5', tick2_24hr_volume: '6.75',
                tick2_price: '', tick2_24hr_change: ''
            });

            await market.apply(venue.db, [1, 2, 3], { asOfBlock: 50 });
            const rows = statsRows(venue);
            assert.strictEqual(decimal.toFixed18(rows[0].price_num), '0.000000000200000000');
            assert.strictEqual(decimal.toFixed18(rows[0].volume_num), '7.250000000000000000');
            assert.strictEqual(decimal.toFixed18(rows[0].change_num), '-3.500000000000000000');
            assert.strictEqual(decimal.toFixed18(rows[0].abs_change_num), '3.500000000000000000');
            assert.strictEqual(rows[0].native_volume_num, null);
            assert.strictEqual(decimal.toFixed18(rows[1].native_volume_num), '4.250000000000000000');
            assert.strictEqual(decimal.toFixed18(rows[2].native_volume_num), '6.750000000000000000');
            assert.deepStrictEqual(rows.map(row => [row.priced, row.active]), [[1, 1], [1, 1], [0, 1]]);

            const totals = counts(venue);
            assert.strictEqual(totals.get('markets'), '3.000000000000000000');
            assert.strictEqual(totals.get('markets_priced'), '2.000000000000000000');
            assert.strictEqual(totals.get('markets_active'), '3.000000000000000000');
            assert.strictEqual(totals.get('markets_native_volume_24h'), '11.000000000000000000');
            assert.deepStrictEqual(venue.sql.rows(
                "SELECT DISTINCT last_index FROM stats_counts WHERE scope='total'"
            ).map(row => row.last_index), [50]);
        } finally {
            venue.close();
        }
    });

    it('quantizes high-precision market sources once without read-back churn', async function(){
        const venue = makeVenue();
        const cases = [
            ['0.' + '3'.repeat(64), '0.333333333333333333'],
            ['0.' + '6'.repeat(64), '0.666666666666666667'],
            ['0.' + '142857'.repeat(10) + '1428', '0.142857142857142857'],
            ['3.' + '3'.repeat(63) + 'e-11', '0.000000000033333333']
        ];
        try {
            for(let index = 0; index < cases.length; index++){
                insertMarket(venue, index + 1, {
                    tick2_price: cases[index][0],
                    tick1_24hr_volume: '1.0000000000000000004',
                    tick2_24hr_change: '-2.0000000000000000005'
                });
            }

            const ids = cases.map((value, index) => index + 1);
            assert.deepStrictEqual(await market.apply(venue.db, ids, { asOfBlock: 60 }), { changed: 4 });
            const write = venue.calls.find(call => /^REPLACE INTO stats_market/.test(call.statement));
            const written = Array.from({ length: 4 }, (_, index) => write.args.slice(index * 9, index * 9 + 9));
            assert.deepStrictEqual(written.map(row => row[3]), cases.map(value => value[1]));
            assert.deepStrictEqual(written.map(row => row[4]), new Array(4).fill('1.000000000000000000'));
            assert.deepStrictEqual(written.map(row => row[5]), new Array(4).fill('-2.000000000000000001'));
        } finally {
            venue.close();
        }
    });

    it('does not rewrite a quantized source after exact decimal read-back', async function(){
        let prior = null;
        const db = { async doQueryStrict(statement, args){
            if(/FROM markets m/.test(statement)) return [{
                market_id: 1, tick1_id: 2, tick2_id: 3,
                tick1_24hr_volume: '1', tick2_24hr_volume: '0', tick2_24hr_change: '0',
                tick2_price: '0.' + '6'.repeat(64),
                prior_market_id: prior && 1, prior_priced: prior && 1, prior_active: prior && 1,
                prior_price_num: prior && prior.price, prior_volume_num: prior && prior.volume,
                prior_change_num: prior && prior.change, prior_abs_change_num: prior && prior.absChange,
                prior_native_volume_num: null
            }];
            if(/^REPLACE INTO stats_market/.test(statement)) prior = {
                price: args[3], volume: args[4], change: args[5], absChange: args[6]
            };
            return [];
        } };

        assert.deepStrictEqual(await market.apply(db, [1], { asOfBlock: 60 }), { changed: 1 });
        assert.strictEqual(prior.price, '0.666666666666666667');
        assert.deepStrictEqual(await market.apply(db, [1], { asOfBlock: 61 }), { changed: 0 });
    });

    it('sweeps a deleted market row and subtracts every total exactly', async function(){
        const venue = makeVenue();
        try {
            insertMarket(venue, 8, {
                tick1_id: 0, tick2_id: 2,
                tick1_24hr_volume: '0.1', tick2_24hr_volume: '0',
                tick2_price: '4', tick2_24hr_change: '-2'
            });
            await market.apply(venue.db, [8], { asOfBlock: 10 });
            venue.sql.db.prepare('DELETE FROM markets WHERE id=?').run(8);
            const result = await market.apply(venue.db, [8], { asOfBlock: 11 });

            assert.deepStrictEqual(result, { changed: 1 });
            assert.deepStrictEqual(statsRows(venue), []);
            assert.deepStrictEqual(Array.from(counts(venue).entries()), []);
        } finally {
            venue.close();
        }
    });

    it('resolves dump natural keys and writes only one changed and one dropped key', async function(){
        const venue = makeVenue();
        try {
            insertMarket(venue, 10, { tick1_id: 1, tick2_id: 2, tick2_price: '1' });
            insertMarket(venue, 20, { tick1_id: 3, tick2_id: 4, tick2_price: '2' });
            insertMarket(venue, 30, { tick1_id: 5, tick2_id: 6, tick2_price: '3' });
            await market.apply(venue.db, [10, 20, 30], { asOfBlock: 20 });

            upsertMarketDump(venue, [
                { id: 100, tick1_id: 1, tick2_id: 2, tick2_price: '1.5' },
                { id: 200, tick1_id: 3, tick2_id: 4, tick2_price: '2' }
            ]);
            assert.deepStrictEqual(venue.sql.rows('SELECT id FROM markets ORDER BY id').map(row => row.id),
                [10, 20, 30]);
            venue.reset();
            const keys = await market.keysFromDump('markets', [
                { tick1_id: 1, tick2_id: 2 },
                { tick1_id: 3, tick2_id: 4 }
            ], { db: venue.db });
            assert.deepStrictEqual(keys, { present: [10, 20], absent: [30] });

            venue.reset();
            const result = await market.apply(venue.db, keys, { asOfBlock: 21 });
            assert.deepStrictEqual(result, { changed: 2 });
            const dedicatedWrites = venue.calls.filter(call =>
                /^\s*(DELETE FROM|REPLACE INTO) stats_market\b/i.test(call.statement));
            const written = [];
            for(const call of dedicatedWrites){
                if(/^\s*DELETE/i.test(call.statement)) written.push(...call.args.map(Number));
                else for(let offset = 0; offset < call.args.length; offset += 9) written.push(Number(call.args[offset]));
            }
            assert.deepStrictEqual(written.sort((a, b) => a - b), [10, 30]);
            assert.deepStrictEqual(statsRows(venue).map(row => row.market_id), [10, 20]);
            assert.strictEqual(decimal.toFixed18(statsRows(venue)[0].price_num), '1.500000000000000000');
            const totals = counts(venue);
            assert.strictEqual(totals.get('markets'), '2.000000000000000000');
            assert.strictEqual(totals.get('markets_priced'), '2.000000000000000000');
        } finally {
            venue.close();
        }
    });

    it('uses exactly six statements for mixed batches of three and three hundred markets', async function(){
        async function statements(size){
            const venue = makeVenue();
            try {
                for(let id = 1; id <= size; id++) insertMarket(venue, id, {
                    tick2_price: String(id), tick1_24hr_volume: '1'
                });
                const ids = Array.from({ length: size }, (_, index) => index + 1);
                await market.apply(venue.db, ids, { asOfBlock: 29 });
                venue.sql.db.prepare('DELETE FROM markets WHERE id=?').run(size);
                venue.sql.db.prepare('UPDATE markets SET tick2_price=tick2_price+1 WHERE id<>?').run(size);
                venue.reset();
                await market.apply(venue.db, ids, { asOfBlock: 30 });
                return {
                    total: venue.calls.length,
                    marketReads: venue.calls.filter(call => /^\s*SELECT[\s\S]+FROM markets m\b/i.test(call.statement)).length,
                    marketDeletes: venue.calls.filter(call => /^\s*DELETE FROM stats_market\b/i.test(call.statement)).length,
                    marketReplaces: venue.calls.filter(call => /^\s*REPLACE INTO stats_market\b/i.test(call.statement)).length,
                    countReads: venue.calls.filter(call => /^\s*SELECT bucket[\s\S]+FROM stats_counts\b/i.test(call.statement)).length,
                    countDeletes: venue.calls.filter(call => /^\s*DELETE FROM stats_counts\b/i.test(call.statement)).length,
                    countInserts: venue.calls.filter(call => /^\s*INSERT INTO stats_counts\b/i.test(call.statement)).length
                };
            } finally {
                venue.close();
            }
        }
        const expected = {
            total: 6,
            marketReads: 1,
            marketDeletes: 1,
            marketReplaces: 1,
            countReads: 1,
            countDeletes: 1,
            countInserts: 1
        };
        assert.deepStrictEqual(await statements(3), expected);
        assert.deepStrictEqual(await statements(300), expected);
    });

    it('walks market ids in bounded backfill batches', async function(){
        const venue = makeVenue();
        try {
            insertMarket(venue, 2);
            insertMarket(venue, 7);
            insertMarket(venue, 11);
            assert.deepStrictEqual(await market.backfillBatch(venue.db, '0', 2), {
                keys: [2, 7], nextCursor: '7', done: false
            });
            assert.deepStrictEqual(await market.backfillBatch(venue.db, '7', 2), {
                keys: [11], nextCursor: '11', done: true
            });
        } finally {
            venue.close();
        }
    });

    it('collects only markets whose first valid order is in the range', async function(){
        const venue = makeVenue();
        try {
            insertMarket(venue, 1, { tick1_id: 1, tick2_id: 2 });
            insertMarket(venue, 2, { tick1_id: 3, tick2_id: 4 });
            insertMarket(venue, 3, { tick1_id: 0, tick2_id: 5 });
            venue.sql.insert('index_statuses', { id: 1, status: 'valid' });
            for(const row of [
                { action_index: 10, block_index: 4, get_tick_id: 1, give_tick_id: 2 },
                { action_index: 20, block_index: 8, get_tick_id: 1, give_tick_id: 2 },
                { action_index: 30, block_index: 8, get_tick_id: 3, give_tick_id: 4 },
                { action_index: 40, block_index: 9, get_tick_id: null, give_tick_id: 5 }
            ]){
                venue.sql.insert('actions', {
                    action_index: row.action_index, block_index: row.block_index, action_id: 1
                });
                venue.sql.insert('orders', {
                    action_index: row.action_index,
                    get_tick_id: row.get_tick_id,
                    give_tick_id: row.give_tick_id,
                    status_id: 1
                });
            }
            assert.deepStrictEqual(await market.collect(venue.db, 7, 9), [2, 3]);
        } finally {
            venue.close();
        }
    });

    it('refreshes the market family once with every market update id', async function(){
        const host = {
            getBlockTime: sinon.stub().resolves(500),
            withMarketsRefreshedAfter: sinon.stub().callsFake(async rows => rows),
            getMarketId: sinon.stub(),
            getMarketInfo: sinon.stub().callsFake(async id => ({ market_id: id })),
            updateMarketInfo: sinon.stub().resolves(),
            refreshStatsFamily: sinon.stub().resolves()
        };
        host.getMarketId.onFirstCall().resolves(9);
        host.getMarketId.onSecondCall().resolves(4);
        host.getMarketId.onThirdCall().resolves(null);

        await ledgerChecks.updateMarkets.call(host, [
            { tick1_id: 1, tick2_id: 2 },
            { tick1_id: 3, tick2_id: 4 },
            { tick1_id: 5, tick2_id: 6 }
        ], 77);

        assert.ok(host.updateMarketInfo.calledTwice);
        assert.ok(host.refreshStatsFamily.calledOnceWithExactly('market', [9, 4], 77));
    });
});
