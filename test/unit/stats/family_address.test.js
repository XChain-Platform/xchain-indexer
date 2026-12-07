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
const family = require('../../../src/stats/families/address.js');
const engine = require('../../../src/stats/engine.js');
const Database = require('../../../src/db');

const TABLES = [
    'actions.sql', 'addresses.sql', 'blocks.sql', 'index_addresses.sql',
    'transactions.sql', 'stats_address.sql', 'stats_counts.sql', 'stats_members.sql'
];

function makeVenue(){
    const sql = makeMigrationDb(TABLES);
    let statements = 0;
    const db = Object.create(Database.prototype);
    db.doQueryStrict = async function(text, args){
        statements += 1;
        const statement = sql.db.prepare(text);
        if(/^\s*(SELECT|WITH)\b/i.test(text))
            return statement.all(...(args || [])).map(row => Object.assign({}, row));
        statement.run(...(args || []));
        return [];
    };
    return {
        db,
        sql,
        statements: () => statements,
        resetStatements: () => { statements = 0; }
    };
}

const CHAIN = [
    { action: 101, block: 1, source: 1, registration: true },
    { action: 102, block: 2, source: 2 },
    { action: 103, block: 3, source: null },
    { action: 104, block: 4, source: 1, registration: true },
    { action: 105, block: 5, source: 3, registration: true },
    { action: 106, block: 6, source: 3 }
];

function seedChain(venue, through){
    const indexes = [
        { id: 1, block: 1 }, { id: 2, block: 2 },
        { id: 3, block: 5 }, { id: 4, block: 1 }
    ];
    for(const row of indexes.filter(row => row.block <= through))
        venue.sql.insert('index_addresses', { id: row.id, address: 'address-' + row.id, block_index: row.block });
    for(const row of CHAIN.filter(row => row.block <= through)){
        venue.sql.insert('blocks', { block_index: row.block, block_time: 1000 + row.block });
        venue.sql.insert('transactions', {
            tx_index: row.action, block_index: row.block, tx_hash_id: row.action, source_id: row.source
        });
        venue.sql.insert('actions', {
            action_index: row.action, block_index: row.block, tx_index: row.action,
            action_id: 1, source_id: row.source
        });
        if(row.registration) venue.sql.insert('addresses', { action_index: row.action });
    }
}

function snapshot(venue){
    return {
        addresses: venue.sql.rows(
            'SELECT source_id, first_action_index, first_block_index, last_action_index, ' +
            'last_block_index, first_time, last_time FROM stats_address ORDER BY source_id'),
        members: venue.sql.rows(
            "SELECT entity_id, state, buckets FROM stats_members WHERE scope='address_reg' ORDER BY entity_id"),
        totals: venue.sql.rows(
            "SELECT bucket, value FROM stats_counts WHERE scope='total' ORDER BY bucket")
            .map(row => ({ bucket: row.bucket, value: String(row.value) }))
    };
}

async function backfill(venue, block){
    let cursor = '0';
    for(let turns = 0; turns < 20; turns += 1){
        const batch = await family.backfillBatch(venue.db, cursor, 2, { asOfBlock: block });
        await family.apply(venue.db, batch.keys, { asOfBlock: block, backfill: true });
        cursor = batch.nextCursor;
        if(batch.done) return cursor;
    }
    throw new Error('address backfill did not finish');
}

async function blockRefresh(venue, through){
    for(let block = 1; block <= through; block += 1)
        await engine.refreshRange(venue.db, block, block, { families: [family] });
}

describe('address stats family @regression @tier1', function(){
    it('makes block refresh equal a fresh two-cursor backfill on the real DDL', async function(){
        const refreshed = makeVenue();
        const rebuilt = makeVenue();
        seedChain(refreshed, 6);
        seedChain(rebuilt, 6);

        await blockRefresh(refreshed, 6);
        const cursor = await backfill(rebuilt, 6);

        assert.strictEqual(cursor, '6100');
        assert.deepStrictEqual(snapshot(refreshed), snapshot(rebuilt));
        assert.deepStrictEqual(snapshot(refreshed).totals, [
            { bucket: 'addresses_registered', value: '3' },
            { bucket: 'addresses_used', value: '3' }
        ]);
        assert.deepStrictEqual(snapshot(refreshed).addresses.map(row => row.source_id), [1, 2, 3]);
        refreshed.sql.close();
        rebuilt.sql.close();
    });

    it('recomputes collected rollback keys and removes an address seen only in orphaned blocks', async function(){
        const rolledBack = makeVenue();
        const rebuilt = makeVenue();
        seedChain(rolledBack, 6);
        seedChain(rebuilt, 3);
        await blockRefresh(rolledBack, 6);

        const keys = await family.collect(rolledBack.db, 4, 6);
        assert.deepStrictEqual(keys, {
            sourceIds: ['1', '3'],
            registrationActionIndexes: ['104', '105']
        });
        rolledBack.sql.db.exec('DELETE FROM addresses WHERE action_index>=104');
        rolledBack.sql.db.exec('DELETE FROM actions WHERE block_index>=4');
        rolledBack.sql.db.exec('DELETE FROM transactions WHERE block_index>=4');
        rolledBack.sql.db.exec('DELETE FROM blocks WHERE block_index>=4');
        rolledBack.sql.db.exec('DELETE FROM index_addresses WHERE block_index>=4');
        await family.apply(rolledBack.db, keys, { asOfBlock: 3 });
        await backfill(rebuilt, 3);

        assert.deepStrictEqual(snapshot(rolledBack), snapshot(rebuilt));
        assert.deepStrictEqual(snapshot(rolledBack).addresses.map(row => row.source_id), [1, 2]);
        assert.deepStrictEqual(snapshot(rolledBack).totals, [
            { bucket: 'addresses_registered', value: '1' },
            { bucket: 'addresses_used', value: '2' }
        ]);
        rolledBack.sql.close();
        rebuilt.sql.close();
    });

    it('ignores system actions with a NULL source', async function(){
        const venue = makeVenue();
        seedChain(venue, 3);
        const keys = await family.collect(venue.db, 3, 3);
        assert.deepStrictEqual(keys.sourceIds, []);
        await family.apply(venue.db, keys, { asOfBlock: 3 });
        assert.deepStrictEqual(snapshot(venue).addresses, []);
        venue.sql.close();
    });

    it('applies over two blocks without family errors and preserves shared total counters', async function(){
        const venue = makeVenue();
        seedChain(venue, 2);
        venue.sql.insert('stats_counts', {
            scope: 'total', bucket: 'other_family', value: 9, last_index: 1, updated_block: 1
        });
        const messages = [];
        const address = Object.assign({ name: 'address' }, family);

        await engine.refreshForBlock(venue.db, 1, { families: [address], log: message => messages.push(message) });
        await engine.refreshForBlock(venue.db, 2, { families: [address], log: message => messages.push(message) });

        assert.deepStrictEqual(messages, []);
        assert.deepStrictEqual(snapshot(venue).totals, [
            { bucket: 'addresses_registered', value: '1' },
            { bucket: 'addresses_used', value: '2' },
            { bucket: 'other_family', value: '9' }
        ]);
        assert.deepStrictEqual(venue.sql.rows(
            "SELECT bucket, value FROM stats_counts WHERE scope='meta' AND bucket='address.cursor'"), [{
            bucket: 'address.cursor', value: 5666
        }]);
        venue.sql.close();
    });

    it('does not clear shared total counters when the family resets after an error', async function(){
        const venue = makeVenue();
        venue.sql.insert('stats_counts', {
            scope: 'total', bucket: 'other_family', value: 9, last_index: 1, updated_block: 1
        });
        const messages = [];
        const broken = Object.assign({}, family, {
            name: 'address',
            async collect(){ throw new Error('forced address failure'); }
        });

        await engine.refreshForBlock(venue.db, 1, { families: [broken], log: message => messages.push(message) });

        assert.strictEqual(messages.length, 1);
        assert.match(messages[0], /stats family address failed/);
        assert.deepStrictEqual(snapshot(venue).totals, [{ bucket: 'other_family', value: '9' }]);
        venue.sql.close();
    });

    it('uses the same statement count for 3 and 300 source recomputations', async function(){
        async function measured(size){
            const venue = makeVenue();
            venue.sql.insert('blocks', { block_index: 1, block_time: 1001 });
            const sourceIds = [];
            for(let source = 1; source <= size; source += 1){
                sourceIds.push(String(source));
                venue.sql.insert('actions', {
                    action_index: source, block_index: 1, action_id: 1, source_id: source
                });
            }
            venue.resetStatements();
            await family.apply(venue.db, { sourceIds, registrationActionIndexes: [] }, { asOfBlock: 1 });
            const statements = venue.statements();
            venue.sql.close();
            return statements;
        }

        assert.strictEqual(await measured(3), await measured(300));
    });
});
