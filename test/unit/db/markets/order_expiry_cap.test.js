/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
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
 * Bound the order, swap and dispenser expiry pass to a deterministic
 * prefix and carry the remaining due rows into later blocks.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');

const expiredItems = require('../../../../src/db/index_tables/expired_items.js');
const gateRegistry = require('../../../../src/consensus/gate_registry.js');
const passes = require('../../../../src/utility/block_passes.js');
const protocol = require('../../../../src/protocol/constants.js');
const { createBook } = require('./helpers/expiry_book');

const CAP = protocol.ORDER_EXPIRY_MAX_PER_BLOCK;
const GATE = 'order_expiry_cap_activation.ORDER_EXPIRY_CAP_ACTIVATION';

function dueRows(count){
    return Array.from({ length: count }, (_, i) => ({
        type: i % 3 === 0 ? 'order' : (i % 3 === 1 ? 'swap' : 'dispenser'),
        action_index: i + 1,
        expiration: 10,
    }));
}

async function runNode(count, network = 'mainnet', blockIndexes = [981500, 981501]){
    let remaining = dueRows(count);
    const blocks = [];
    const limits = [];
    const db = {
        async getExpiredItems(_blockTime, limit){
            limits.push(limit);
            return remaining.slice(0, limit === undefined ? remaining.length : limit);
        },
        async getExpiredCoinpayObligations(){ return []; },
    };
    const actions = {
        async processAction(name, _payload, data){
            blocks[blocks.length - 1].push([name, data['ACTION_INDEX']]);
            remaining = remaining.filter(row => row.action_index !== data['ACTION_INDEX']);
        },
    };
    const context = { config: { NETWORK: network, COIN: 'BTC' } };

    for(const blockIndex of blockIndexes){
        blocks.push([]);
        await passes.processExpirations.call(context, actions, db, blockIndex, 1000 + blockIndex);
    }
    return { blocks, limits, remaining };
}

async function runSqlBook(reverse = false){
    const book = createBook();
    // Reverse unordered reads in the second book so an unordered sweep diverges.
    if(reverse) book.sql.exec('PRAGMA reverse_unordered_selects = ON');
    const types = ['order', 'swap', 'dispenser'];
    try {
        const inputs = Array.from({ length: 58 }, (_, i) => ({
            type: types[i % types.length], index: i + 1, expiration: i === 57 ? 5000 : 1000,
        }));
        for(const row of reverse ? inputs.slice().reverse() : inputs)
            book.seed(row.type, row.index, row.expiration);
        book.sql.exec(`CREATE TABLE expiry_actions (
            action_index INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT,
            item_index INTEGER, block_index INTEGER, block_time INTEGER)`);
        const actions = {
            async processAction(name, payload, data){
                const type = name.replace('_EXPIRE', '').toLowerCase();
                assert.ok(types.includes(type));
                assert.strictEqual(payload, null);
                const result = book.sql.prepare('INSERT INTO expiry_actions (action, item_index, block_index, block_time) VALUES (?, ?, ?, ?)')
                    .run(name, data.ACTION_INDEX, data.BLOCK_INDEX, data.BLOCK_TIME);
                book.sql.prepare(`INSERT INTO ${type}_statuses VALUES (?, ?, 3)`)
                    .run(1000 + Number(result.lastInsertRowid), data.ACTION_INDEX);
            },
        };
        const snapshots = [];
        for(const blockIndex of [100, 101, 102, 103]){
            const blockTime = 901 + blockIndex;
            await passes.processExpirations.call({ config: book.db.config }, actions, book.db, blockIndex, blockTime);
            const rows = {};
            for(const table of ['actions', 'expiry_actions', ...types.flatMap(type => [type + 's', type + '_statuses', type + '_edits'])])
                rows[table] = book.sql.prepare(`SELECT * FROM ${table} ORDER BY action_index`).all();
            snapshots.push({ rows, remaining: await book.db.getExpiredItems(blockTime) });
        }
        return snapshots;
    } finally {
        book.close();
    }
}

describe('order expiry per-block cap @regression @tier1', function(){
    it('publishes a positive protocol cap', function(){
        assert.strictEqual(CAP, 25);
    });

    it('limits the globally ordered database query', async function(){
        let query;
        let args;
        const db = {
            util: { isNull: value => value === null || value === undefined },
            async doQuery(sql, binds){ query = sql; args = binds; return []; },
        };

        await expiredItems.getExpiredItems.call(db, 1000, CAP);

        assert.match(query, /ORDER BY action_index ASC LIMIT \?/);
        assert.deepStrictEqual(args, [1000, 1000, 1000, CAP]);
    });

    it('processes one exact prefix and carries the remainder to the next block', async function(){
        const first = await runNode(CAP + 2);
        const second = await runNode(CAP + 2);

        assert.deepStrictEqual(first, second, 'two nodes must derive the same per-block actions');
        assert.deepStrictEqual(first.limits, [CAP, CAP]);
        assert.deepStrictEqual(first.blocks[0].map(([, index]) => index),
            Array.from({ length: CAP }, (_, i) => i + 1));
        assert.deepStrictEqual(first.blocks[1].map(([, index]) => index), [CAP + 1, CAP + 2]);
        assert.deepStrictEqual(first.remaining, []);
    });

    it('arms the cap at the 1.0.2 mainnet heights and at genesis on regtest', function(){
        assert.strictEqual(gateRegistry.activeAt(GATE, 'mainnet', 'BTC', 981499, null), false);
        assert.strictEqual(gateRegistry.activeAt(GATE, 'mainnet', 'BTC', 981500, null), true);
        assert.strictEqual(gateRegistry.activeAt(GATE, 'regtest', 'BTC', 0, null), true);
        const testnetHeights = { BTC: 166100, LTC: 5162100, DOGE: 68162700 };
        for(const coin of ['BTC', 'LTC', 'DOGE']){
            assert.strictEqual(gateRegistry.activeAt(GATE, 'testnet', coin, testnetHeights[coin] - 1, null), false);
            assert.strictEqual(gateRegistry.activeAt(GATE, 'testnet', coin, testnetHeights[coin], null), true);
        }
    });

    it('keeps the legacy full-drain behavior below activation', async function(){
        const result = await runNode(CAP + 2, 'testnet', [166099]);

        assert.deepStrictEqual(result.limits, [undefined]);
        assert.strictEqual(result.blocks[0].length, CAP + 2);
        assert.deepStrictEqual(result.remaining, []);
    });

    it('SQL book processes 25 of 57 due items per block and carries every remaining row', async function(){
        const snapshots = await runSqlBook();
        for(const [tick, processed] of [25, 50, 57, 57].entries()){
            const { rows, remaining } = snapshots[tick];
            assert.strictEqual(rows.expiry_actions.length, processed, `processed count after tick ${tick}`);
            assert.deepStrictEqual(rows.expiry_actions.map(row => row.item_index),
                Array.from({ length: processed }, (_, i) => i + 1));
            assert.deepStrictEqual(remaining.map(row => row.action_index),
                Array.from({ length: 57 - processed }, (_, i) => processed + i + 1));
            for(const row of rows.expiry_actions){
                assert.strictEqual(row.block_index, 100 + Math.floor((row.item_index - 1) / 25));
                assert.strictEqual(row.block_time, 901 + row.block_index);
            }
            const statuses = ['order', 'swap', 'dispenser'].flatMap(type => rows[type + '_statuses']);
            assert.strictEqual(statuses.filter(row => row.status_id === 3).length, processed);
            assert.deepStrictEqual(rows.order_statuses.filter(row => row.order_action_index === 58)
                .map(row => row.status_id), [2], 'future item stays open');
        }
    });

    it('independent SQL books reach identical rows at every block despite reversed insertion order', async function(){
        const first = await runSqlBook();
        const second = await runSqlBook(true);
        assert.deepStrictEqual(first, second);
        assert.strictEqual(first[0].remaining.length, 32);
        assert.strictEqual(first[2].rows.expiry_actions.length, 57);
        assert.deepStrictEqual(first[2], first[3], 'a drained backlog creates no further state changes');
    });
});
