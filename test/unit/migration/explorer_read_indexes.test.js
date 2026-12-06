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
 **********************************************************************/

'use strict';

process.env.INDEXER_COIN    = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');

const Database = require('../../../src/db');
const { makeMigrationDb, migrationStatements, MIG_DIR } = require('../../helpers/sqlMigrationDb');

const MIGRATION = '2026-12-05-explorer-read-indexes.sql';
const EXPECTED_MIGRATION_STATEMENTS = [
    'ALTER TABLE blocks ADD INDEX IF NOT EXISTS block_time (block_time, block_index)',
    'ALTER TABLE contracts ADD INDEX IF NOT EXISTS block_index (block_index)',
    'ALTER TABLE contract_executions ADD INDEX IF NOT EXISTS gas_used (gas_used, action_index), ' +
        'ADD INDEX IF NOT EXISTS method_name (method_name(191), action_index)',
];
const EXPECTED_DDL = {
    'blocks.sql': ['CREATE INDEX block_time ON blocks (block_time, block_index);'],
    'contracts.sql': ['CREATE INDEX block_index ON contracts (block_index);'],
    'contract_executions.sql': [
        'CREATE INDEX gas_used ON contract_executions (gas_used, action_index);',
        'CREATE INDEX method_name ON contract_executions (method_name(191), action_index);',
    ],
};
const normalize = sql => String(sql).replace(/\s+/g, ' ').trim();

describe('explorer read indexes migration @regression', function(){
    it('is mode=auto and adds exactly the four non-unique indexes', function(){
        const raw = fs.readFileSync(path.join(MIG_DIR, MIGRATION), 'utf8');
        assert.strictEqual(Database.prototype.migrationMode(raw), 'auto');
        const statements = migrationStatements(MIGRATION).map(normalize);
        assert.deepStrictEqual(statements, EXPECTED_MIGRATION_STATEMENTS);
        assert.doesNotMatch(raw, /method_name\s+USING\s+BTREE/i);
        assert.strictEqual((raw.match(/\bADD\s+INDEX\s+IF\s+NOT\s+EXISTS\b/gi) || []).length, 4);
        assert.strictEqual((statements.join('\n').match(/\b(?:UNIQUE|FULLTEXT)\b/gi) || []).length, 0);
    });

    it('declares the same four index shapes in the canonical DDL files', function(){
        const sqlDir = path.join(MIG_DIR, '..');
        for(const [file, expected] of Object.entries(EXPECTED_DDL)){
            const raw = fs.readFileSync(path.join(sqlDir, file), 'utf8');
            const names = expected.map(line => /CREATE INDEX (\w+)/.exec(line)[1]);
            const declarations = raw.split('\n').map(normalize).filter(line =>
                names.some(name => new RegExp('^CREATE\\s+INDEX\\s+' + name + '\\s+', 'i').test(line)));
            assert.deepStrictEqual(declarations, expected, file);
        }
    });

    it('seeks the lowest-time block at or after the bound when block times are out of order', function(){
        const db = makeMigrationDb(['blocks.sql']);
        try {
            db.insert('blocks', { block_index: 700, block_time: 1500 });
            db.insert('blocks', { block_index: 701, block_time: 1300 });
            db.insert('blocks', { block_index: 702, block_time: 1400 });
            db.insert('blocks', { block_index: 699, block_time: 1400 });
            const rows = db.rows(
                'SELECT block_index FROM blocks WHERE block_time >= ? ' +
                'ORDER BY block_time ASC, block_index ASC LIMIT 1', [1350]);
            assert.deepStrictEqual(rows, [{ block_index: 699 }]);
        } finally {
            db.close();
        }
    });
});
