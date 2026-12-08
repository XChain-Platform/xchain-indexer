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
const { makeMigrationDb } = require('../../helpers/sqlMigrationDb.js');
const family = require('../../../src/stats/families/dispense_week.js');

const MONDAY = 1704067200;
const WEEK = 604800;

function makeVenue(rows){
    const sql = makeMigrationDb([
        'blocks.sql', 'actions.sql', 'dispenses.sql', 'index_statuses.sql', 'stats_counts.sql'
    ]);
    sql.insert('index_statuses', { id: 1, status: 'valid' });
    sql.insert('index_statuses', { id: 2, status: 'invalid' });
    const blocks = new Map();
    for(const row of rows){
        if(!blocks.has(row.block)){
            sql.insert('blocks', { block_index: row.block, block_time: row.time });
            blocks.set(row.block, true);
        }
        sql.insert('actions', {
            action_index: row.action, block_index: row.block, action_id: 1
        });
        sql.insert('dispenses', {
            action_index: row.action, destination_id: row.buyer,
            status_id: row.valid === false ? 2 : 1
        });
    }
    const statements = [];
    const db = {
        async doQueryStrict(text, args){
            statements.push(text);
            const statement = sql.db.prepare(text);
            if(/^\s*SELECT\b/i.test(text))
                return statement.all(...(args || [])).map(row => Object.assign({}, row));
            statement.run(...(args || []));
            return [];
        }
    };
    return { db, sql, statements, reset(){ statements.length = 0; } };
}

function fixture(weeks = 6){
    const rows = [];
    for(let index = 0; index < weeks; index++){
        rows.push({
            block: index + 1,
            time: MONDAY + (index * WEEK) + (index % 5) * 7200,
            action: (index + 1) * 10,
            buyer: 100 + (index % 3),
            valid: index % 4 !== 1
        });
    }
    rows.push({ block: 2, time: MONDAY + WEEK + 7200, action: 21, buyer: 100, valid: true });
    rows.push({ block: 5, time: MONDAY + (4 * WEEK) + 28800, action: 51, buyer: 104, valid: true });
    return rows;
}

function countRows(venue){
    return venue.sql.rows(
        "SELECT scope, bucket, value FROM stats_counts WHERE scope <> 'meta' ORDER BY scope, bucket"
    ).map(row => ({ scope: row.scope, bucket: row.bucket, value: String(row.value) }));
}

async function applyBlocks(venue, first, last){
    for(let block = first; block <= last; block++){
        const keys = await family.collect(venue.db, block, block, {});
        await family.apply(venue.db, keys, { direction: 1, asOfBlock: block });
    }
}

async function applyBackfill(venue, asOfBlock, limit){
    let cursor = '0';
    let done = false;
    while(!done){
        const batch = await family.backfillBatch(venue.db, cursor, limit);
        await family.apply(venue.db, batch.keys, {
            direction: 1, asOfBlock, cursor, backfill: true
        });
        cursor = batch.nextCursor;
        done = batch.done;
    }
}

describe('dispense week stats family @regression @tier1', function(){
    it('makes block-by-block collection equal an action-index backfill', async function(){
        const rows = fixture();
        const live = makeVenue(rows);
        const rebuilt = makeVenue(rows);
        await applyBlocks(live, 1, 6);
        await applyBackfill(rebuilt, 6, 3);
        assert.deepStrictEqual(countRows(live), countRows(rebuilt));
        live.sql.close();
        rebuilt.sql.close();
    });

    it('makes a three-block rollback equal a backfill of the shorter chain', async function(){
        const rows = fixture(8);
        const full = makeVenue(rows);
        const shorter = makeVenue(rows.filter(row => row.block <= 5));
        await applyBlocks(full, 1, 8);
        const removed = await family.collect(full.db, 6, 8, {});
        await family.apply(full.db, removed, { direction: -1, asOfBlock: 5 });
        await applyBackfill(shorter, 5, 2);
        assert.deepStrictEqual(countRows(full), countRows(shorter));
        full.sql.close();
        shorter.sql.close();
    });

    it('uses decimal Monday 00:00 UTC buckets for every collected week', async function(){
        const venue = makeVenue(fixture());
        const keys = await family.collect(venue.db, 1, 6, {});
        for(const row of keys.weeks){
            assert.match(row.bucket, /^\d+$/);
            assert.strictEqual(new Date(Number(row.bucket) * 1000).getUTCDay(), 1);
            assert.strictEqual(Number(row.bucket) % 86400, 0);
        }
        venue.sql.close();
    });

    it('puts out-of-order testnet block times in each block own week', async function(){
        const venue = makeVenue([
            { block: 1, time: MONDAY + 2 * WEEK + 9, action: 10, buyer: 1, valid: true },
            { block: 2, time: MONDAY + 17, action: 20, buyer: 2, valid: true },
            { block: 3, time: MONDAY + WEEK + 25, action: 30, buyer: 3, valid: true }
        ]);
        await applyBlocks(venue, 1, 3);
        const buckets = venue.sql.rows(
            "SELECT bucket FROM stats_counts WHERE scope='dispense_week_tries' ORDER BY bucket"
        ).map(row => String(row.bucket));
        assert.deepStrictEqual(buckets, [MONDAY, MONDAY + WEEK, MONDAY + 2 * WEEK].map(String));
        venue.sql.close();
    });

    it('skips live rows above the delta cursor until backfill is ready', async function(){
        const venue = makeVenue([
            { block: 10, time: MONDAY, action: 100, buyer: 7, valid: true },
            { block: 10, time: MONDAY, action: 200, buyer: 8, valid: true }
        ]);
        const gated = await family.collect(venue.db, 10, 10, { cursor: '100' });
        await family.apply(venue.db, gated, { direction: 1, asOfBlock: 10 });
        assert.deepStrictEqual(countRows(venue).filter(row => row.scope === 'dispense_buyer'), [
            { scope: 'dispense_buyer', bucket: '7', value: '1' }
        ]);
        assert.strictEqual(countRows(venue).find(row =>
            row.scope === 'total' && row.bucket === 'dispenses').value, '1');
        venue.sql.close();
    });

    it('keeps the statement count constant from two to one hundred weeks', async function(){
        async function measured(weeks){
            const venue = makeVenue(fixture(weeks).filter(row => row.action % 10 === 0));
            venue.reset();
            const keys = await family.collect(venue.db, 1, weeks, {});
            await family.apply(venue.db, keys, { direction: 1, asOfBlock: weeks });
            const count = venue.statements.length;
            venue.sql.close();
            return count;
        }
        assert.strictEqual(await measured(2), await measured(100));
    });
});
