'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../../..');
const FILE = '2026-12-26-ledger-address-action-index.sql';

function read(relative){
    return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

function applyIndexes(raw, schema){
    for(const match of raw.matchAll(/ALTER TABLE\s+(credits|debits)[\s\S]*?ADD INDEX( IF NOT EXISTS)?\s+(\w+)\s*\(([^)]+)\)\s*;/gi)){
        const table = match[1].toLowerCase();
        const name = match[3].toLowerCase();
        const columns = match[4].split(',').map(value => value.trim().toLowerCase());
        const indexes = schema[table] || (schema[table] = new Map());
        if(indexes.has(name)){
            if(!match[2]) throw new Error('duplicate index ' + name);
            continue;
        }
        indexes.set(name, columns);
    }
    return schema;
}

describe('ledger address/action indexes @regression @tier1', function () {
    it('declares the same compact indexes on fresh and migrated schemas', function () {
        const migration = read('src/sql/migrations/' + FILE);
        for(const table of ['credits', 'debits']){
            const name = table + '_address_action_tick';
            assert.match(read('src/sql/' + table + '.sql'),
                new RegExp('CREATE INDEX ' + name + ' ON ' + table + ' \\(address_id, action_index, tick_id\\);'));
            assert.match(migration,
                new RegExp('ADD INDEX IF NOT EXISTS ' + name + ' \\(address_id, action_index, tick_id\\)'));
        }
        assert.strictEqual((migration.match(/ALGORITHM=INPLACE/g) || []).length, 2);
        assert.strictEqual((migration.match(/LOCK=NONE/g) || []).length, 2);
    });

    it('runs twice and also succeeds when both indexes already exist', function () {
        const migration = read('src/sql/migrations/' + FILE);
        const fresh = applyIndexes(migration, {});
        applyIndexes(migration, fresh);
        assert.deepStrictEqual([...fresh.credits],
            [['credits_address_action_tick', ['address_id', 'action_index', 'tick_id']]]);
        assert.deepStrictEqual([...fresh.debits],
            [['debits_address_action_tick', ['address_id', 'action_index', 'tick_id']]]);

        const existing = {
            credits: new Map([['credits_address_action_tick', ['address_id', 'action_index', 'tick_id']]]),
            debits: new Map([['debits_address_action_tick', ['address_id', 'action_index', 'tick_id']]]),
        };
        applyIndexes(migration, existing);
        assert.strictEqual(existing.credits.size, 1);
        assert.strictEqual(existing.debits.size, 1);
    });
});
