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
 * The grouped early-decide reads against a disposable real MariaDB.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const mariadb = require('mariadb');
const path = require('path');

const Utility = require('../../../src/utility');
const credits = require('../../../src/db/credits');
const votes = require('../../../src/db/votes');

const DB_HOST = process.env.TEST_DB_HOST || '127.0.0.1';
const DB_PORT = parseInt(process.env.TEST_DB_PORT || '3306', 10);
const DB_USER = process.env.TEST_DB_USER || 'root';
const DB_PASS = process.env.TEST_DB_PASS || '';
const DB_NAME = 'xchain_poll_batch_' + crypto.createHash('sha1').update(__filename + process.pid).digest('hex').slice(0, 12);
const SQL_DIR = path.resolve(__dirname, '../../../src/sql');

function randomSource(seed){
    return function(){
        seed |= 0;
        seed = seed + 0x6D2B79F5 | 0;
        let value = Math.imul(seed ^ seed >>> 15, 1 | seed);
        value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value;
        return ((value ^ value >>> 14) >>> 0) / 4294967296;
    };
}

async function createTables(conn){
    const tables = ['index_addresses', 'actions', 'credits', 'debits', 'votes', 'vote_delegations'];
    for(const table of tables){
        const ddl = fs.readFileSync(path.join(SQL_DIR, table + '.sql'), 'utf8').replace(/--[^\n]*/g, '');
        await conn.query(ddl);
    }
}

async function seedLedger(conn, rand){
    for(let id = 1; id <= 24; id++){
        await conn.query('INSERT INTO index_addresses (id, address) VALUES (?, ?)',
            [id, 'addr_' + String(id).padStart(2, '0')]);
        await conn.query('INSERT INTO actions (action_index, block_index, action_id) VALUES (?, ?, 1)', [id, 1]);
        await conn.query('INSERT INTO credits (action_index, tick_id, address_id, amount) VALUES (?, 7, ?, ?)',
            [id, id, String(1000 + Math.floor(rand() * 1000))]);
    }
    for(let move = 0; move < 240; move++){
        const action = 100 + move;
        const block = 2 + Math.floor(rand() * 38);
        const address = 1 + Math.floor(rand() * 24);
        const table = rand() < 0.58 ? 'credits' : 'debits';
        const amount = String(1 + Math.floor(rand() * 12));
        await conn.query('INSERT INTO actions (action_index, block_index, action_id) VALUES (?, ?, 1)', [action, block]);
        await conn.query('INSERT INTO ' + table + ' (action_index, tick_id, address_id, amount) VALUES (?, 7, ?, ?)',
            [action, address, amount]);
    }
}

function makePolls(rand){
    const modes = ['balance', 'flat', 'quadratic', 'time_weighted'];
    return Array.from({ length: 80 }, (_, offset) => ({
        action_index: 1000 + offset,
        block_index: 3 + Math.floor(rand() * 15),
        tick_id: 7,
        end_block: 80,
        options: '["one","two","three"]',
        tally_mode: rand() < 0.5 ? 'approval' : 'split',
        weight_mode: offset < 50 ? 'balance' : modes[Math.floor(rand() * modes.length)],
        quorum: rand() < 0.5 ? null : '0.05',
        min_voters: rand() < 0.5 ? null : 2,
        min_vote_balance: rand() < 0.5 ? null : '2',
    }));
}

async function seedBallots(conn, polls, rand){
    let action = 10000;
    for(const poll of polls){
        const voters = new Set();
        while(voters.size < 8) voters.add(1 + Math.floor(rand() * 24));
        for(const voter of voters){
            const picks = poll.tally_mode === 'split' ? 2 : 1;
            for(let pick = 0; pick < picks; pick++)
                await conn.query(`INSERT INTO votes
                    (poll_index, action_index, block_index, voter_address_id, choice, share)
                    VALUES (?, ?, 20, ?, ?, ?)`,
                [poll.action_index, action, voter, (voter + pick) % 3, String(1 + pick)]);
            action++;
        }
    }
    for(let i = 1; i <= 6; i++)
        await conn.query(`INSERT INTO vote_delegations
            (action_index, block_index, tick_id, delegator_address_id, delegate_address_id)
            VALUES (?, ?, 7, ?, ?)`,
            [20000 + i, 5 + i, i, i + 6]);
}

async function handlerReads(conn, work){
    await conn.query('FLUSH STATUS');
    await work();
    const rows = await conn.query("SHOW SESSION STATUS LIKE 'Handler_read%'");
    const detail = Object.fromEntries(rows.filter(row => Number(row.Value) > 0)
        .map(row => [row.Variable_name, Number(row.Value)]));
    return { total: Object.values(detail).reduce((sum, value) => sum + value, 0), detail };
}

async function addLedgerHistory(conn, from, count){
    const credits = [], debits = [];
    for(let offset = 0; offset < count; offset++){
        const action = from + offset;
        const row = [action, 7, 1 + offset % 24, '1'];
        (offset % 2 ? debits : credits).push(row);
    }
    const sql = 'INSERT INTO %s (action_index, tick_id, address_id, amount) VALUES (?, ?, ?, ?)';
    if(credits.length) await conn.batch(sql.replace('%s', 'credits'), credits);
    if(debits.length) await conn.batch(sql.replace('%s', 'debits'), debits);
}

function makeDb(conn, polls){
    const pollById = new Map(polls.map(p => [Number(p.action_index), p]));
    const counts = { holderReads: 0, watermarkReads: 0 };
    const db = Object.assign({
        util: new Utility(), config: { NETWORK: 'regtest', COIN: 'BTC' },
        getPoll: async id => pollById.get(Number(id)), getTicker: async () => 'TKN',
        createTicker: async () => 7, getLatestBlockIndex: async () => 40,
        doQuery: async (sql, args) => {
            if(/SELECT p\.poll_index, p\.tick_id/.test(sql)) counts.watermarkReads++;
            if(/FROM\s+(credits|debits) m/i.test(sql)) counts.holderReads++;
            return conn.query(sql, args);
        },
    }, credits, votes);
    return { db, counts };
}

async function oldWatermark(conn, poll){
    const rows = await conn.query(
        `SELECT
            (SELECT COALESCE(MAX(action_index),0) FROM votes WHERE poll_index=?) AS v,
            (SELECT COALESCE(MAX(action_index),0) FROM vote_delegations WHERE tick_id=?) AS d,
            GREATEST((SELECT COALESCE(MAX(action_index),0) FROM credits WHERE tick_id=?),
                     (SELECT COALESCE(MAX(action_index),0) FROM debits WHERE tick_id=?)) AS l`,
        [poll.action_index, poll.tick_id, poll.tick_id, poll.tick_id]);
    const row = rows[0];
    return String(row.v || 0) + ':' + String(row.d || 0) + ':' + String(row.l || 0);
}

async function referenceResults(db, conn, polls){
    const watermarks = new Map();
    const tallies = new Map();
    for(const poll of polls){
        watermarks.set(String(poll.action_index), await oldWatermark(conn, poll));
        tallies.set(String(poll.action_index), await db.getPollTally(poll.action_index, 40));
    }
    return { watermarks, tallies };
}

async function groupedResults(db, polls){
    const watermarks = await db.getPollTallyInputWatermarks(polls);
    const tallies = new Map();
    const shared = { holders: new Map() };
    for(const poll of polls)
        tallies.set(String(poll.action_index), await db.getPollTally(poll.action_index, 40, shared));
    return { watermarks, tallies };
}

function plainMap(map){
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
}

async function priorReadCounts(ctx, polls){
    ctx.counts.holderReads = 0;
    ctx.counts.watermarkReads = 0;
    for(const poll of polls){
        await oldWatermark(ctx.conn, poll);
        await ctx.db.getPollTally(poll.action_index, 40);
    }
    return { holderReads: ctx.counts.holderReads, watermarkReads: polls.length };
}

async function groupedReadCounts(ctx, polls){
    ctx.counts.holderReads = 0;
    ctx.counts.watermarkReads = 0;
    await groupedResults(ctx.db, polls);
    return { holderReads: ctx.counts.holderReads, watermarkReads: ctx.counts.watermarkReads };
}

function registerLedgerHistoryCase(ctx){
    it('keeps grouped watermark index reads flat as ledger history grows', async function () {
        const selected = ctx.polls.slice(0, 50);
        await addLedgerHistory(ctx.conn, 100000, 2000);
        const small = await handlerReads(ctx.conn, () => ctx.db.getPollTallyInputWatermarks(selected));
        await addLedgerHistory(ctx.conn, 200000, 18000);
        const large = await handlerReads(ctx.conn, () => ctx.db.getPollTallyInputWatermarks(selected));
        const evidence = 'small=' + JSON.stringify(small) + ' large=' + JSON.stringify(large);
        assert.ok(small.total < 500 && large.total < 500,
            'index-end reads must stay bounded: ' + evidence);
        assert.ok(large.total <= small.total + 20,
            'index-end reads must not scale with ledger rows: ' + evidence);
    });
}

describe('poll tally grouped reads against real MariaDB @tier3', function () {
    this.timeout(120000);
    const ctx = {};

    before(async function () {
        if(process.env.POLL_TALLY_LIVE_DB !== '1') this.skip();
        ctx.admin = await mariadb.createConnection({
            host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASS, multipleStatements: true,
        });
        await ctx.admin.query('DROP DATABASE IF EXISTS `' + DB_NAME + '`');
        await ctx.admin.query('CREATE DATABASE `' + DB_NAME + '`');
        ctx.conn = await mariadb.createConnection({
            host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASS,
            database: DB_NAME, multipleStatements: true,
        });
        await createTables(ctx.conn);
        const rand = randomSource(0x51A7BEEF);
        await seedLedger(ctx.conn, rand);
        ctx.polls = makePolls(rand);
        await seedBallots(ctx.conn, ctx.polls, rand);
        Object.assign(ctx, makeDb(ctx.conn, ctx.polls));
    });

    after(async function () {
        if(ctx.conn) await ctx.conn.end();
        if(ctx.admin){
            await ctx.admin.query('DROP DATABASE IF EXISTS `' + DB_NAME + '`');
            await ctx.admin.end();
        }
    });

    it('matches the prior watermark and tally results across randomized polls and ledger moves', async function () {
        const prior = await referenceResults(ctx.db, ctx.conn, ctx.polls);
        const grouped = await groupedResults(ctx.db, ctx.polls);
        assert.deepStrictEqual(plainMap(grouped.watermarks), plainMap(prior.watermarks));
        assert.deepStrictEqual(plainMap(grouped.tallies), plainMap(prior.tallies));
        const altered = new Map(grouped.watermarks);
        altered.set(String(ctx.polls[0].action_index), 'negative-control');
        assert.throws(() => assert.deepStrictEqual(plainMap(altered), plainMap(prior.watermarks)),
            assert.AssertionError);
    });

    for(const pollCount of [5, 50]){
        it('keeps grouped watermark and holder reads flat at ' + pollCount + ' same-token polls', async function () {
            const selected = ctx.polls.slice(0, pollCount);
            const prior = await priorReadCounts(ctx, selected);
            const grouped = await groupedReadCounts(ctx, selected);
            assert.deepStrictEqual(prior, { holderReads: pollCount * 2, watermarkReads: pollCount });
            assert.deepStrictEqual(grouped, { holderReads: 2, watermarkReads: 1 });
        });
    }

    registerLedgerHistoryCase(ctx);
});
