'use strict';

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');
const sinon  = require('sinon');

const Database = require('../../../src/db');

const SQL_DIR = path.join(__dirname, '..', '..', '..', 'src', 'sql');
const BALANCES_SQL = path.join(SQL_DIR, 'balances.sql');
const BALANCES_MIGRATION = path.join(SQL_DIR, 'migrations',
    '2026-12-06-balances-numeric-amount-index.sql');

function liveColumnsWithoutAmountNum(inst, raw){
    return inst.parseExpectedColumns(raw).filter(c => c.name !== 'amount_num').map((c, i) => ({
        COLUMN_NAME: c.name, IS_NULLABLE: c.nullable ? 'YES' : 'NO', COLUMN_TYPE: 'varchar(250)',
        COLUMN_KEY: c.name === 'id' ? 'PRI' : '', EXTRA: c.name === 'id' ? 'auto_increment' : '',
        COLUMN_DEFAULT: null, COLLATION_NAME: null, COLUMN_COMMENT: '', GENERATION_EXPRESSION: '',
        ORDINAL_POSITION: i + 1
    }));
}

function liveBalancesIndexes(){
    return [
        { INDEX_NAME: 'tick_id', NON_UNIQUE: 1, INDEX_TYPE: 'BTREE', COLUMN_NAME: 'tick_id', SEQ_IN_INDEX: 1, SUB_PART: null },
        { INDEX_NAME: 'addr_tick', NON_UNIQUE: 0, INDEX_TYPE: 'BTREE', COLUMN_NAME: 'address_id', SEQ_IN_INDEX: 1, SUB_PART: null },
        { INDEX_NAME: 'addr_tick', NON_UNIQUE: 0, INDEX_TYPE: 'BTREE', COLUMN_NAME: 'tick_id', SEQ_IN_INDEX: 2, SUB_PART: null },
    ];
}

describe('manual migration object deferral @regression', function () {
    afterEach(function () { sinon.restore(); });

    it('defers the balances numeric column and index to their manual migration', async function () {
        sinon.stub(console, 'warn');
        const inst = Object.create(Database.prototype);
        inst.dbName = 'xchain_test';
        inst.schemaShapeDrift = new Map();
        const liveColumns = liveColumnsWithoutAmountNum(inst, fs.readFileSync(BALANCES_SQL, 'utf8'));
        const liveIndexes = liveBalancesIndexes();
        const queries = [];
        const dbc = { query: async (sql) => {
            queries.push(sql);
            return /information_schema\.columns/i.test(sql) ? liveColumns : liveIndexes;
        } };

        await inst.alterTableForDrift('balances.sql', dbc);
        await inst.reconcileTableIndexes('balances.sql', dbc);

        assert.ok(queries.some(sql => /^ALTER TABLE.*ADD COLUMN.*amount_num/i.test(sql)),
            'boot must add the instant virtual column needed by readers');
        assert.ok(!queries.some(sql => /^ALTER TABLE.*ADD INDEX.*balances_tick_amount_address/i.test(sql)),
            'boot must not build the manual-owned index');
        const entry = inst.schemaShapeDrift.get('balances');
        assert.strictEqual(entry.manualColumns, undefined);
        assert.deepStrictEqual(entry.manualIndexes.map(i => i.name), ['balances_tick_amount_address']);
        assert.match(inst.schemaShapeSummary(), /1 manual-owned index deferral\(s\)/);
        assert.doesNotMatch(inst.schemaShapeSummary(), /manual-owned column deferral/);
        const migration = fs.readFileSync(BALANCES_MIGRATION, 'utf8');
        assert.match(migration, /^-- xchain:migration mode=manual/);
        assert.match(migration, /ADD COLUMN IF NOT EXISTS amount_num/);
        assert.match(migration, /ADD INDEX IF NOT EXISTS balances_tick_amount_address/);
    });
});
