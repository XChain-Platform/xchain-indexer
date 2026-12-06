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
const governance = require('../../../src/stats/families/governance.js');

const START_BLOCK = 68025718;
const LAST_BALLOT_BLOCK = 68025862;
const FINAL_BLOCK = 68025863;
const CLEAR_BLOCK = 68025864;
const MGRTEST_TICK_ID = 77;

function makeVenue(){
    const sql = makeMigrationDb([
        'index_statuses.sql', 'polls.sql', 'votes.sql', 'vote_delegations.sql',
        'stats_counts.sql', 'stats_members.sql'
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
    return {
        db,
        sql,
        statements: () => statements,
        resetStatements(){ statements = 0; }
    };
}

function seedStatuses(venue){
    venue.sql.insert('index_statuses', { id: 1, status: 'valid' });
    venue.sql.insert('index_statuses', { id: 2, status: 'refused' });
}

function seedReady(venue){
    venue.sql.insert('stats_counts', {
        scope: 'meta', bucket: 'governance.cursor', value: 0, last_index: 0, updated_block: 0
    });
    venue.sql.insert('stats_counts', {
        scope: 'meta', bucket: 'governance.ready', value: 1, last_index: 0, updated_block: 0
    });
}

function insertPoll(venue, actionIndex, blockIndex, statusId = 1){
    venue.sql.insert('polls', {
        action_index: actionIndex,
        block_index: blockIndex,
        poll_status: 'open',
        status_id: statusId
    });
}

function insertBallot(venue, actionIndex, blockIndex, voter, choice){
    venue.sql.insert('votes', {
        action_index: actionIndex,
        block_index: blockIndex,
        poll_index: 5794,
        voter_address_id: voter,
        choice,
        share: '1',
        status_id: 1
    });
}

function insertDelegation(venue, actionIndex, blockIndex, delegate){
    venue.sql.insert('vote_delegations', {
        action_index: actionIndex,
        block_index: blockIndex,
        tick_id: MGRTEST_TICK_ID,
        delegator_address_id: 103,
        delegate_address_id: delegate,
        status_id: 1
    });
}

function finalizePoll(venue){
    venue.sql.db.prepare(
        'UPDATE polls SET poll_status=\'finalized\', resolved_block=? WHERE action_index=?'
    ).run(FINAL_BLOCK, 5794);
}

function seedEvent(venue, block){
    if(block === START_BLOCK) insertPoll(venue, 5794, block);
    if(block === START_BLOCK + 1) insertBallot(venue, 5795, block, 101, 0);
    if(block === START_BLOCK + 2) insertDelegation(venue, 5796, block, 101);
    if(block === START_BLOCK + 3) insertBallot(venue, 5797, block, 102, 0);
    if(block === START_BLOCK + 4) insertPoll(venue, 5799, block, 2);
    if(block === START_BLOCK + 5) insertPoll(venue, 5800, block);
    if(block === LAST_BALLOT_BLOCK) insertBallot(venue, 5798, block, 101, 1);
    if(block === FINAL_BLOCK) finalizePoll(venue);
    if(block === CLEAR_BLOCK) insertDelegation(venue, 5801, block, null);
}

function seedStory(venue, through){
    seedStatuses(venue);
    for(let block = START_BLOCK; block <= through; block++) seedEvent(venue, block);
}

function rows(venue, sql, args){
    return venue.sql.rows(sql, args).map(row => Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, value == null ? null : String(value)])));
}

function model(venue){
    return {
        counts: rows(venue,
            "SELECT scope, bucket, value FROM stats_counts WHERE scope <> 'meta' ORDER BY scope ASC, bucket ASC"),
        members: rows(venue,
            'SELECT scope, entity_id, state, buckets FROM stats_members ORDER BY scope ASC, entity_id ASC')
    };
}

function assertFinalCounts(venue){
    assert.deepStrictEqual(rows(venue,
        "SELECT bucket, value FROM stats_counts WHERE scope='gov' ORDER BY bucket ASC"), [
        { bucket: 'ballots', value: '3' },
        { bucket: 'polls_finalized', value: '1' },
        { bucket: 'polls_open', value: '1' },
        { bucket: 'polls_refused', value: '1' }
    ]);
    assert.deepStrictEqual(rows(venue,
        "SELECT bucket, value FROM stats_counts WHERE scope='gov_delegations' ORDER BY bucket ASC"), [
        { bucket: String(MGRTEST_TICK_ID), value: '1' }
    ]);
}

async function backfill(venue, block){
    process.env.XCHAIN_STATS_BACKFILL_BATCH = '2';
    process.env.XCHAIN_STATS_BACKFILL_MS = '10000';
    await engine.refreshForBlock(venue.db, block, { families: [{ name: 'governance', ...governance }] });
}

describe('governance stats family @regression @tier1', function(){
    afterEach(function(){
        delete process.env.XCHAIN_STATS_BACKFILL_BATCH;
        delete process.env.XCHAIN_STATS_BACKFILL_MS;
    });

    it('matches block refreshes to a limit-two backfill for the live TDOGE story', async function(){
        const live = makeVenue();
        seedStatuses(live);
        seedReady(live);
        for(let block = START_BLOCK; block <= FINAL_BLOCK; block++){
            seedEvent(live, block);
            await engine.refreshForBlock(live.db, block,
                { families: [{ name: 'governance', ...governance }] });
        }
        assertFinalCounts(live);

        const rebuilt = makeVenue();
        seedStory(rebuilt, FINAL_BLOCK);
        await backfill(rebuilt, FINAL_BLOCK + 1);
        assert.deepStrictEqual(model(live), model(rebuilt));
        live.sql.close();
        rebuilt.sql.close();
    });

    it('clears an active delegation and recomputes a three-block rollback', async function(){
        const live = makeVenue();
        seedStory(live, FINAL_BLOCK);
        await backfill(live, FINAL_BLOCK + 1);
        insertDelegation(live, 5801, CLEAR_BLOCK, null);
        await engine.refreshForBlock(live.db, CLEAR_BLOCK,
            { families: [{ name: 'governance', ...governance }] });
        assert.deepStrictEqual(rows(live,
            "SELECT bucket, value FROM stats_counts WHERE scope='gov_delegations' ORDER BY bucket ASC"), []);

        const collected = await engine.collectRange(live.db, LAST_BALLOT_BLOCK, CLEAR_BLOCK,
            { families: [{ name: 'governance', ...governance }] });
        live.sql.db.prepare('DELETE FROM polls WHERE block_index BETWEEN ? AND ?')
            .run(LAST_BALLOT_BLOCK, CLEAR_BLOCK);
        live.sql.db.prepare('DELETE FROM votes WHERE block_index BETWEEN ? AND ?')
            .run(LAST_BALLOT_BLOCK, CLEAR_BLOCK);
        live.sql.db.prepare('DELETE FROM vote_delegations WHERE block_index BETWEEN ? AND ?')
            .run(LAST_BALLOT_BLOCK, CLEAR_BLOCK);
        live.sql.db.prepare(
            "UPDATE polls SET poll_status='open', resolved_block=NULL WHERE resolved_block >= ?"
        ).run(LAST_BALLOT_BLOCK);
        await engine.applyRollback(live.db, collected, LAST_BALLOT_BLOCK - 1,
            { families: [{ name: 'governance', ...governance }] });

        const shorter = makeVenue();
        seedStory(shorter, LAST_BALLOT_BLOCK - 1);
        await backfill(shorter, LAST_BALLOT_BLOCK - 1);
        assert.deepStrictEqual(model(live), model(shorter));
        assert.deepStrictEqual(rows(live,
            "SELECT bucket, value FROM stats_counts WHERE scope='gov' ORDER BY bucket ASC"), [
            { bucket: 'ballots', value: '2' },
            { bucket: 'polls_open', value: '2' },
            { bucket: 'polls_refused', value: '1' }
        ]);
        assert.deepStrictEqual(rows(live,
            "SELECT bucket, value FROM stats_counts WHERE scope='gov_delegations' ORDER BY bucket ASC"), [
            { bucket: String(MGRTEST_TICK_ID), value: '1' }
        ]);
        live.sql.close();
        shorter.sql.close();
    });

    it('keeps one refresh statement count constant from 3 keys to 300 keys', async function(){
        async function measured(size){
            const venue = makeVenue();
            seedStatuses(venue);
            seedReady(venue);
            for(let index = 0; index < size; index++) insertPoll(venue, 7000 + index, 99);
            venue.resetStatements();
            await engine.refreshForBlock(venue.db, 99,
                { families: [{ name: 'governance', ...governance }] });
            const count = venue.statements();
            venue.sql.close();
            return count;
        }
        assert.strictEqual(await measured(3), await measured(300));
    });

    it('extracts all governance keys from replica dump rows', function(){
        assert.deepStrictEqual(governance.keysFromDump('polls', [
            { action_index: 8 }, { action_index: 7 }, { action_index: 8 }
        ]), { polls: [7, 8] });
        assert.deepStrictEqual(governance.keysFromDump('votes', [
            { action_index: 4 }, { action_index: 3 }
        ]), { ballots: [3, 4] });
        assert.deepStrictEqual(governance.keysFromDump('vote_delegations', [
            { tick_id: MGRTEST_TICK_ID }, { tick_id: null }, { tick_id: MGRTEST_TICK_ID }
        ]), { ticks: [MGRTEST_TICK_ID] });
    });
});
