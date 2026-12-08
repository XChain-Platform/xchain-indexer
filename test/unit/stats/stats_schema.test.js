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

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');

const lifecycle = require('../../../src/hub/table_lifecycle.js');
const rows      = require('../../../src/stats/rows.js');
const { makeMigrationDb } = require('../../helpers/sqlMigrationDb.js');

const ROOT      = path.join(__dirname, '..', '..', '..');
const SQL_DIR   = path.join(ROOT, 'src', 'sql');
const MIGRATION = path.join(SQL_DIR, 'migrations', '2026-12-05-stats-read-model-tables.sql');
const HEADER_MIGRATION = path.join(SQL_DIR, 'migrations', '2026-12-05-explorer-read-indexes.sql');
const TABLES = [
    'stats_counts',
    'stats_members',
    'stats_token',
    'stats_address',
    'stats_dispenser',
    'stats_market',
];
const INDEXES = {
    stats_counts:    ['scope_value'],
    stats_members:   ['scope_state'],
    stats_token:     ['holders', 'dispenses_valid', 'supply_num'],
    stats_address:   ['first_action_index', 'last_time'],
    stats_dispenser: ['status', 'valid', 'tries', 'stock_num', 'lot_num'],
    stats_market:    ['priced', 'active_volume', 'active_change'],
};
const HASH_NOTE = 'Explorer read model built by each node from its own hashed tables after the block hashes and state roots are computed; no consensus reader.';
const LIFECYCLE_NOTE = 'Not streamed and excluded from snapshots (OPERATOR_LOCAL): each replica builds these tables itself with the vendored engine (xchain-sync src/stats/). A replica rolls them back through stats.applyRollback in its ClientRollback.';

function read(file){
    return fs.readFileSync(file, 'utf8');
}

function sqlAgplHeader(raw){
    const match = /--\*{68}\n[\s\S]*?\n--\*{68}/.exec(raw);
    assert.ok(match, 'missing SQL AGPL header');
    return match[0];
}

function tableBody(raw, table){
    const clean = raw.replace(/--.*$/gm, '');
    const match = new RegExp(
        'CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+' + table +
        '\\s*\\(([\\s\\S]*?)\\)\\s*ENGINE=InnoDB\\s+DEFAULT\\s+CHARSET=utf8\\s+COLLATE=utf8_general_ci\\s*;',
        'i'
    ).exec(clean);
    assert.ok(match, 'missing CREATE TABLE body for ' + table);
    return match[1].replace(/\s+/g, ' ').trim();
}

function indexes(raw, table){
    const found = [];
    const re = new RegExp(
        'CREATE\\s+(UNIQUE\\s+)?INDEX(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+(\\w+)\\s+ON\\s+' +
        table + '\\s*\\(([^;]+)\\)\\s*;', 'gi'
    );
    let match;
    while((match = re.exec(raw)) !== null){
        found.push({ name: match[2], unique: !!match[1], columns: match[3].replace(/\s+/g, ' ').trim() });
    }
    return found;
}

function assertColumnComments(raw, table){
    const match = new RegExp(
        'CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+' + table +
        '\\s*\\(([\\s\\S]*?)\\)\\s*ENGINE=', 'i'
    ).exec(raw);
    assert.ok(match, table);
    const columns = match[1].split('\n').map(line => line.trim())
        .filter(line => line && !/^PRIMARY\s+KEY\b/i.test(line));
    assert.ok(columns.length > 0, table + ' has no parsed columns');
    for(const line of columns) assert.match(line, /--\s+\S/, table + ' column lacks a one-line comment: ' + line);
}

function strictDb(sql){
    const calls = [];
    return {
        calls,
        async doQueryStrict(statement, args){
            calls.push({ statement, args: args || [] });
            sql.db.prepare(statement).run(...(args || []));
            return [];
        },
    };
}

describe('stats read-model schema @regression @tier1', function(){
    it('keeps the exact recent-migration AGPL header after the mode directive', function(){
        const expected = '-- xchain:migration mode=auto\n' + sqlAgplHeader(read(HEADER_MIGRATION)) + '\n\n';
        assert.strictEqual(read(MIGRATION).slice(0, expected.length), expected);
    });

    it('keeps every definition and the migration on the same table and index shape', function(){
        const migration = read(MIGRATION);
        assert.strictEqual((migration.match(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS/gi) || []).length, TABLES.length);
        for(const table of TABLES){
            const definition = read(path.join(SQL_DIR, table + '.sql'));
            assert.strictEqual(tableBody(definition, table), tableBody(migration, table), table);
            assert.deepStrictEqual(indexes(definition, table), indexes(migration, table), table);
            assert.deepStrictEqual(indexes(definition, table).map(i => i.name), INDEXES[table], table);
            assertColumnComments(definition, table);
            assertColumnComments(migration, table);
        }
    });

    it('registers all six tables as local recomputed unhashed read models', function(){
        for(const table of TABLES){
            const entry = lifecycle.entry(table);
            assert.ok(entry, table + ' has no lifecycle row');
            assert.deepStrictEqual({
                owner: entry.owner,
                replication: entry.replication,
                rollback: entry.rollback,
                replicaRollback: entry.replicaRollback,
                hashed: entry.hashed,
                note: entry.note,
            }, {
                owner: 'indexer',
                replication: 'follower-derived',
                rollback: 'recomputed',
                replicaRollback: 'recomputed',
                hashed: { classes: [], note: HASH_NOTE },
                note: LIFECYCLE_NOTE,
            }, table);
        }
    });

    it('keeps the stats row helper dependency-free', function(){
        const source = read(path.join(ROOT, 'src', 'stats', 'rows.js'));
        assert.deepStrictEqual([...source.matchAll(/\brequire\s*\(([^)]+)\)/g)].map(m => m[1]), []);
    });

    it('deletes only named dedicated-table keys through strict statements', async function(){
        const sql = makeMigrationDb(TABLES.map(t => t + '.sql'));
        const db  = strictDb(sql);
        try {
            sql.insert('stats_token', { tick_id: 1 });
            sql.insert('stats_token', { tick_id: 2 });
            sql.insert('stats_address', { source_id: 1, first_action_index: 1, first_block_index: 1, last_action_index: 1, last_block_index: 1 });
            sql.insert('stats_address', { source_id: 2, first_action_index: 2, first_block_index: 2, last_action_index: 2, last_block_index: 2 });
            sql.insert('stats_dispenser', { dispenser_action_index: 1, status: 'open' });
            sql.insert('stats_dispenser', { dispenser_action_index: 2, status: 'closed' });
            sql.insert('stats_market', { market_id: 1 });
            sql.insert('stats_market', { market_id: 2 });

            await rows.deleteStatsTokens(db, [1]);
            await rows.deleteStatsAddresses(db, [1]);
            await rows.deleteStatsDispensers(db, [1]);
            await rows.deleteStatsMarkets(db, [1]);

            assert.deepStrictEqual(sql.rows('SELECT tick_id FROM stats_token ORDER BY tick_id'), [{ tick_id: 2 }]);
            assert.deepStrictEqual(sql.rows('SELECT source_id FROM stats_address ORDER BY source_id'), [{ source_id: 2 }]);
            assert.deepStrictEqual(sql.rows('SELECT dispenser_action_index FROM stats_dispenser ORDER BY dispenser_action_index'), [{ dispenser_action_index: 2 }]);
            assert.deepStrictEqual(sql.rows('SELECT market_id FROM stats_market ORDER BY market_id'), [{ market_id: 2 }]);
            assert.strictEqual(db.calls.length, 4);
        } finally {
            sql.close();
        }
    });

    it('scopes shared-table deletes and family resets without touching neighboring rows', async function(){
        const sql = makeMigrationDb(TABLES.map(t => t + '.sql'));
        const db  = strictDb(sql);
        try {
            for(const scope of ['drop', 'keep']){
                sql.insert('stats_members', { scope, entity_id: 1, state: null, buckets: '' });
                sql.insert('stats_members', { scope, entity_id: 2, state: null, buckets: '' });
                sql.insert('stats_counts', { scope, bucket: 'one' });
                sql.insert('stats_counts', { scope, bucket: 'two' });
            }
            sql.insert('stats_token', { tick_id: 1 });

            await rows.deleteStatsMembers(db, 'keep', [1]);
            await rows.deleteStatsCounts(db, 'keep', ['one']);
            await rows.clearStatsScopes(db, ['drop'], ['stats_token']);

            assert.deepStrictEqual(sql.rows('SELECT scope, entity_id FROM stats_members ORDER BY scope, entity_id'),
                [{ scope: 'keep', entity_id: 2 }]);
            assert.deepStrictEqual(sql.rows('SELECT scope, bucket FROM stats_counts ORDER BY scope, bucket'),
                [{ scope: 'keep', bucket: 'two' }]);
            assert.deepStrictEqual(sql.rows('SELECT tick_id FROM stats_token'), []);
        } finally {
            sql.close();
        }
    });

    it('does no work for empty lists and chunks lists after 1000 values', async function(){
        const calls = [];
        const db = { async doQueryStrict(statement, args){ calls.push({ statement, args }); } };
        await rows.deleteStatsTokens(db, []);
        await rows.deleteStatsAddresses(db, []);
        await rows.deleteStatsDispensers(db, []);
        await rows.deleteStatsMarkets(db, []);
        await rows.deleteStatsMembers(db, 'scope', []);
        await rows.deleteStatsCounts(db, 'scope', []);
        await rows.clearStatsScopes(db, [], []);
        assert.deepStrictEqual(calls, []);

        await rows.deleteStatsTokens(db, Array.from({ length: 1001 }, (_, i) => i + 1));
        assert.strictEqual(calls.length, 2);
        assert.strictEqual(calls[0].args.length, 1000);
        assert.strictEqual(calls[1].args.length, 1);
    });
});
