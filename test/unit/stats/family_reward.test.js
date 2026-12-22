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
const decimal = require('../../../src/stats/decimal.js');
const engine = require('../../../src/stats/engine.js');
const family = require('../../../src/stats/families/reward.js');

function makeVenue(){
    const sql = makeMigrationDb([
        'blocks.sql', 'validator_rewards.sql', 'anchor_reward_reconcile_log.sql', 'stats_counts.sql'
    ]);
    let statements = 0;
    const db = {
        async doQueryStrict(text, args){
            statements += 1;
            const statement = sql.db.prepare(text);
            if(/^\s*(SELECT|WITH)\b/i.test(text))
                return statement.all(...(args || [])).map(row => Object.assign({}, row));
            statement.run(...(args || []));
            return [];
        }
    };
    return { db, sql, statements: () => statements, reset(){ statements = 0; } };
}

function seedBlocks(venue, count){
    const days = [0, 10, 10, 11, 12, 12, 13];
    for(let block = 1; block <= count; block++) venue.sql.insert('blocks', {
        id: block, block_index: block, block_time: days[block] * 86400 + block
    });
}

const REWARDS = Object.freeze({
    winner: { id: 1, source_id: 1, signing_pubkey_id: 1, reward_type: 'anchor_bundle',
        round_reference: 7, round_qualifier: 0, amount: '3.375', block_index: 1 },
    loser: { id: 2, source_id: 2, signing_pubkey_id: 2, reward_type: 'anchor_bundle',
        round_reference: 7, round_qualifier: 0, amount: '7.125', block_index: 1 },
    oracle1: { id: 3, source_id: 1, signing_pubkey_id: 1, reward_type: 'oracle_round',
        round_reference: 8, round_qualifier: 0, amount: '4', block_index: 2 },
    attest: { id: 4, source_id: 3, signing_pubkey_id: 3, reward_type: 'attest_fee',
        round_reference: 9, round_qualifier: 0, amount: '0.5', block_index: 3 },
    oracle2: { id: 5, source_id: 1, signing_pubkey_id: 1, reward_type: 'oracle_round',
        round_reference: 10, round_qualifier: 0, amount: '6', block_index: 5 },
    archive: { id: 6, source_id: 4, signing_pubkey_id: 4, reward_type: 'anchor_archive',
        round_reference: 11, round_qualifier: 6, amount: '2', block_index: 6 }
});

function insertReward(venue, reward){
    venue.sql.insert('validator_rewards', reward);
}

function applyStep(venue, block){
    if(block === 1){
        insertReward(venue, REWARDS.winner);
        insertReward(venue, REWARDS.loser);
    } else if(block === 2){
        insertReward(venue, REWARDS.oracle1);
    } else if(block === 3){
        insertReward(venue, REWARDS.attest);
    } else if(block === 4){
        venue.sql.insert('anchor_reward_reconcile_log', {
            id: 1, anchor_action_index: null, reward_type: REWARDS.loser.reward_type,
            round_reference: REWARDS.loser.round_reference, round_qualifier: 0,
            source_id: REWARDS.loser.source_id, signing_pubkey_id: REWARDS.loser.signing_pubkey_id,
            amount: REWARDS.loser.amount, reward_block_index: REWARDS.loser.block_index,
            reward_derive_block_index: null, block_index: 4
        });
        venue.sql.db.prepare('DELETE FROM validator_rewards WHERE id=?').run(REWARDS.loser.id);
    } else if(block === 5){
        insertReward(venue, REWARDS.oracle2);
    } else if(block === 6){
        insertReward(venue, REWARDS.archive);
    }
}

async function incremental(count){
    const venue = makeVenue();
    seedBlocks(venue, count);
    for(let block = 1; block <= count; block++){
        applyStep(venue, block);
        const rows = await family.collect(venue.db, block, block, {});
        await family.apply(venue.db, rows, { direction: 1, asOfBlock: block });
    }
    return venue;
}

function finalChain(count){
    const venue = makeVenue();
    seedBlocks(venue, count);
    for(let block = 1; block <= count; block++) applyStep(venue, block);
    return venue;
}

async function backfill(venue, limit = 2){
    let cursor = '0';
    for(;;){
        const batch = await family.backfillBatch(venue.db, cursor, limit, {});
        await family.apply(venue.db, batch.keys, { direction: 1, asOfBlock: 100 });
        cursor = batch.nextCursor;
        if(batch.done) break;
    }
}

function counters(venue){
    return venue.sql.rows(
        `SELECT scope, bucket, value
           FROM stats_counts
          ORDER BY scope ASC, bucket ASC`).map(row => ({
        scope: row.scope, bucket: row.bucket,
        value: decimal.toFixed18(row.value)
    }));
}

function scope(venue, name){
    return venue.sql.rows(
        'SELECT bucket, value FROM stats_counts WHERE scope=? ORDER BY bucket ASC', [name]);
}

describe('reward stats family @regression @tier1', function(){
    it('block-by-block equals an ascending primary-key backfill', async function(){
        const live = await incremental(6);
        const rebuilt = finalChain(6);
        await backfill(rebuilt);
        assert.deepStrictEqual(counters(live), counters(rebuilt));
        live.sql.close();
        rebuilt.sql.close();
    });

    it('a reconcile delete moves the loser out of its earlier day', async function(){
        const venue = makeVenue();
        seedBlocks(venue, 4);
        applyStep(venue, 1);
        await family.apply(venue.db, await family.collect(venue.db, 1, 1),
            { direction: 1, asOfBlock: 1 });
        assert.deepStrictEqual(scope(venue, 'reward_day').map(row => [row.bucket, Number(row.value)]),
            [['10:anchor_bundle', 2]]);
        applyStep(venue, 4);
        await family.apply(venue.db, await family.collect(venue.db, 4, 4),
            { direction: 1, asOfBlock: 4 });
        assert.deepStrictEqual(scope(venue, 'reward_day').map(row => [row.bucket, Number(row.value)]),
            [['10:anchor_bundle', 1]]);
        assert.strictEqual(decimal.toFixed18(scope(venue, 'reward_day_amount')[0].value),
            '3.375000000000000000');
        venue.sql.close();
    });

    it('a three-block rollback with a restored loser equals the shorter-chain backfill', async function(){
        const rolled = await incremental(6);
        const collected = await family.collect(rolled.db, 4, 6, {});
        rolled.sql.db.prepare('DELETE FROM validator_rewards WHERE block_index >= 4').run();
        insertReward(rolled, REWARDS.loser);
        rolled.sql.db.prepare('DELETE FROM anchor_reward_reconcile_log WHERE block_index >= 4').run();
        await family.apply(rolled.db, collected, { direction: -1, asOfBlock: 3 });

        const shorter = finalChain(3);
        await backfill(shorter, 1);
        assert.deepStrictEqual(counters(rolled), counters(shorter));
        rolled.sql.close();
        shorter.sql.close();
    });

    it('counts a reward once when it arrives in a block that is still rebuilding', async function(){
        const venue = makeVenue();
        const ctx = { families: [Object.assign({ name: 'reward' }, family)], log(message){ throw new Error(message); } };
        seedBlocks(venue, 6);
        process.env.XCHAIN_STATS_BACKFILL_MS = '0';
        try {
            for(const block of [1, 2, 3]) applyStep(venue, block);
            await engine.refreshForBlock(venue.db, 3, ctx);
        } finally {
            delete process.env.XCHAIN_STATS_BACKFILL_MS;
        }
        assert.deepStrictEqual(scope(venue, 'total').map(row => [row.bucket, Number(row.value)]), [['rewards', 4]]);
        venue.sql.close();
    });

    it('limits a rebuilding delta to counted rewards and refuses a reconcile it cannot place', async function(){
        const venue = finalChain(3);
        assert.deepStrictEqual(await family.collect(venue.db, 1, 3, { cursor: '0' }), []);
        const partial = await family.collect(venue.db, 1, 3, { cursor: '2' });
        assert.deepStrictEqual(partial.map(row => [row.type, Number(row.count)]), [['anchor_bundle', 2]]);
        applyStep(venue, 4);
        await assert.rejects(family.collect(venue.db, 4, 4, { cursor: '2' }), /partial rebuild/);
        assert.deepStrictEqual(await family.collect(venue.db, 4, 4, { cursor: '0' }), []);
        venue.sql.close();
    });

    it('per-type totals equal the sum of their day buckets', async function(){
        const venue = finalChain(6);
        await backfill(venue);
        assert.deepStrictEqual(scope(venue, 'total').map(row => [row.bucket, Number(row.value)]),
            [['rewards', 5]]);
        for(const amount of [false, true]){
            const days = scope(venue, amount ? 'reward_day_amount' : 'reward_day');
            const types = new Map();
            for(const row of days){
                const type = row.bucket.slice(row.bucket.indexOf(':') + 1);
                types.set(type, decimal.add(types.get(type) || '0', row.value));
            }
            const totals = scope(venue, amount ? 'reward_type_amount' : 'reward_type_count');
            assert.deepStrictEqual(totals.map(row => [row.bucket, decimal.toFixed18(row.value)]),
                Array.from(types, ([type, value]) => [type, value]).sort((a, b) => a[0].localeCompare(b[0])));
        }
        venue.sql.close();
    });

    it('uses the same statement count for one day and sixty days', async function(){
        async function measured(days){
            const venue = makeVenue();
            for(let block = 1; block <= days; block++){
                venue.sql.insert('blocks', { id: block, block_index: block, block_time: block * 86400 });
                venue.sql.insert('validator_rewards', {
                    id: block, source_id: block, signing_pubkey_id: block,
                    reward_type: 'oracle_round', round_reference: block, round_qualifier: 0,
                    amount: '1', block_index: block
                });
            }
            venue.reset();
            await family.apply(venue.db, await family.collect(venue.db, 1, days),
                { direction: 1, asOfBlock: days });
            const count = venue.statements();
            venue.sql.close();
            return count;
        }
        assert.strictEqual(await measured(1), await measured(60));
    });
});
