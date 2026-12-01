'use strict';

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');

const Database = require('../../../src/db');

const SQL_FILE = path.join(__dirname, '..', '..', '..', 'src', 'sql', 'attest_validator_stats.sql');

describe('alterTableForDrift(): unhealed drift report @regression', function () {

    it('includes a skipped NOT NULL column in the boot shape summary', async function () {
        const inst = Object.create(Database.prototype);
        inst.dbName = 'xchain_test';
        inst.schemaShapeDrift = new Map();
        const expected = inst.parseExpectedColumns(fs.readFileSync(SQL_FILE, 'utf8'));
        const live = expected.filter(c => c.name !== 'id').map((c, i) => ({
            COLUMN_NAME: c.name, IS_NULLABLE: c.nullable ? 'YES' : 'NO', COLUMN_TYPE: 'varchar(256)',
            COLUMN_KEY: '', EXTRA: '', COLUMN_DEFAULT: null, COLLATION_NAME: null,
            COLUMN_COMMENT: '', GENERATION_EXPRESSION: '', ORDINAL_POSITION: i + 1
        }));
        const queries = [];
        const db = { query: async (sql) => {
            queries.push(sql);
            return /information_schema\.columns/i.test(sql) ? live : [];
        } };

        await inst.alterTableForDrift('attest_validator_stats.sql', db);

        assert.deepStrictEqual(inst.schemaShapeDrift.get('attest_validator_stats').unhealed, ['id']);
        assert.ok(!queries.some(sql => /ALTER TABLE.*ADD COLUMN\s+`?id`?\b/i.test(sql)), 'skipped id must not be added');
        const summary = inst.schemaShapeSummary();
        assert.ok(/^SCHEMA SHAPE DRIFT: 1 table\(s\)/.test(summary), summary);
        assert.ok(/1 unhealed column drift\(s\)/.test(summary), summary);
        assert.ok(/attest_validator_stats: unhealed columns id/.test(summary), summary);
    });
});
