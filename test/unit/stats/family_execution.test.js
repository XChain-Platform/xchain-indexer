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
const crypto = require('crypto');

const { makeMigrationDb } = require('../../helpers/sqlMigrationDb.js');
const execution = require('../../../src/stats/families/execution.js');

const STATUS_IDS = {
    valid: 1, reverted: 2, 'invalid: insufficient fee': 3,
    failed: 4, out_of_resource: 5, unusual: 6
};

function executionRow(index, fields){
    return Object.assign({
        action_index: index,
        contract_index: 100 + (index % 3),
        caller_id: 1 + (index % 7),
        method_name: 'spin',
        input_params: null,
        gas_used: 1,
        gas_limit: 1,
        status_id: STATUS_IDS.valid,
        error_message: null,
        emitted_count: 0,
        block_index: 1 + Math.floor((index - 1) / 13),
        assembler_action_index: null,
        fee_payment_mode: null
    }, fields || {});
}

function makeVenue(rows){
    const sql = makeMigrationDb([
        'contract_executions.sql', 'index_statuses.sql', 'stats_counts.sql'
    ]);
    let statements = 0;
    const texts = [];
    const db = {
        async doQueryStrict(text, args){
            statements += 1;
            texts.push(text);
            const statement = sql.db.prepare(text);
            if(/^\s*(SELECT|WITH)\b/i.test(text))
                return statement.all(...(args || [])).map(row => Object.assign({}, row));
            statement.run(...(args || []));
            return [];
        }
    };
    for(const [status, id] of Object.entries(STATUS_IDS)) sql.insert('index_statuses', { id, status });
    for(const row of rows) sql.insert('contract_executions', row);
    return { db, sql, statements: () => statements, texts };
}

function countRows(venue, scope){
    return venue.sql.rows(
        'SELECT bucket, value, last_index FROM stats_counts WHERE scope=? ORDER BY bucket', [scope]
    ).map(row => ({
        bucket: String(row.bucket), value: String(row.value), last_index: String(row.last_index)
    }));
}

function countValue(venue, scope, bucket){
    const row = countRows(venue, scope).find(item => item.bucket === bucket);
    return row ? row.value : '0';
}

async function collectAndApply(venue, from, to, direction, asOfBlock){
    const keys = await execution.collect(venue.db, from, to, {});
    await execution.apply(venue.db, keys, { direction, asOfBlock });
    return keys;
}

function tdogeRows(){
    const longName = 'l'.repeat(230);
    const methods = [];
    for(let i = 0; i < 55; i++) methods.push('spin');
    for(let i = 0; i < 6; i++) methods[i] = 'poke';
    for(let i = 6; i < 12; i++) methods[i] = 'enter';
    methods[12] = 'toString';
    methods[13] = '__proto__';
    methods[14] = longName;
    methods[54] = 'poke';
    methods[5] = 'spin';
    const statuses = [
        ...new Array(60).fill('valid'),
        ...new Array(6).fill('reverted'),
        ...new Array(6).fill('invalid: insufficient fee'),
        ...new Array(2).fill('failed'),
        'out_of_resource'
    ];
    return Array.from({ length: 75 }, (_, offset) => {
        const index = offset + 1;
        const constructor = index <= 20;
        return executionRow(index, {
            contract_index: constructor ? index : 500 + (index % 4),
            method_name: constructor ? 'constructor' : methods[index - 21],
            status_id: STATUS_IDS[statuses[offset]],
            gas_used: index === 75 ? 3395744 - 74 : 1
        });
    });
}

function shortChainRows(){
    return [
        executionRow(1, { contract_index: 1, caller_id: 1, method_name: 'constructor', block_index: 1 }),
        executionRow(2, { contract_index: 10, caller_id: 1, method_name: 'poke', block_index: 2 }),
        executionRow(3, { contract_index: 10, caller_id: 2, method_name: 'enter', block_index: 3 }),
        executionRow(4, { contract_index: 10, caller_id: 2, method_name: 'poke', block_index: 4 }),
        executionRow(5, { contract_index: 11, caller_id: 3, method_name: 'toString', block_index: 5 }),
        executionRow(6, { contract_index: 10, caller_id: 3, method_name: 'enter', block_index: 6 })
    ];
}

async function backfill(venue, asOfBlock, limit){
    let cursor = '0', done = false;
    while(!done){
        const batch = await execution.backfillBatch(venue.db, cursor, limit, { asOfBlock });
        await execution.apply(venue.db, batch.keys, { direction: 1, asOfBlock });
        cursor = batch.nextCursor;
        done = batch.done;
    }
}

function allCounts(venue){
    return venue.sql.rows(
        'SELECT scope, bucket, value, last_index FROM stats_counts ORDER BY scope, bucket'
    ).map(row => [String(row.scope), String(row.bucket), String(row.value), String(row.last_index)]);
}

describe('stats execution family @regression @tier1', function(){
    it('builds the TDOGE execution totals, statuses, callers and user method buckets', async function(){
        const venue = makeVenue(tdogeRows());
        try {
            const keys = await collectAndApply(venue, 1, 6, 1, 6);
            assert.ok(keys.methods instanceof Map);
            assert.strictEqual(countValue(venue, 'total', 'executions'), '75');
            assert.strictEqual(countValue(venue, 'total', 'exec_gas'), '3395744');
            assert.strictEqual(countValue(venue, 'total', 'exec_constructor'), '20');
            assert.strictEqual(countValue(venue, 'total', 'exec_callers'), '7');
            assert.deepStrictEqual(countRows(venue, 'exec_caller').map(row => row.bucket), [
                '00000000000000000001', '00000000000000000002', '00000000000000000003',
                '00000000000000000004', '00000000000000000005', '00000000000000000006',
                '00000000000000000007'
            ]);
            assert.deepStrictEqual(countRows(venue, 'exec_status').map(row => [row.bucket, row.value]), [
                ['failed', '2'], ['invalid', '6'], ['out_of_resource', '1'],
                ['reverted', '6'], ['valid', '60']
            ]);
            assert.strictEqual(countValue(venue, 'exec_method', 'poke'), '6');
            assert.strictEqual(countValue(venue, 'exec_method', 'enter'), '6');
            assert.strictEqual(countValue(venue, 'exec_method', 'toString'), '1');
            assert.strictEqual(countValue(venue, 'exec_method', '__proto__'), '1');
            const longName = 'l'.repeat(230);
            const longBucket = longName.slice(0, 160) + '~' +
                crypto.createHash('sha256').update(longName, 'utf8').digest('hex').slice(0, 30);
            assert.strictEqual(longBucket.length, 191);
            assert.strictEqual(countValue(venue, 'exec_method', longBucket), '1');
            const methods = countRows(venue, 'exec_method');
            assert.ok(Number(methods.find(row => row.bucket === 'poke').last_index) >
                Number(methods.find(row => row.bucket === 'enter').last_index));
        } finally {
            venue.sql.close();
        }
    });

    it('uses exact status classes and puts unmatched or NULL joined text in other', async function(){
        const rows = [
            executionRow(1, { status_id: 99 }),
            executionRow(2, { status_id: STATUS_IDS.unusual }),
            executionRow(3, { status_id: STATUS_IDS['invalid: insufficient fee'] })
        ];
        const venue = makeVenue(rows);
        try {
            await collectAndApply(venue, 1, 1, 1, 1);
            assert.strictEqual(countValue(venue, 'exec_status', 'other'), '2');
            assert.strictEqual(countValue(venue, 'exec_status', 'invalid'), '1');
        } finally {
            venue.sql.close();
        }
    });

    it('makes a three-block rollback equal a shorter-chain backfill and repairs newest calls', async function(){
        const rows = shortChainRows();
        const rolled = makeVenue(rows);
        const rebuilt = makeVenue(rows.filter(row => row.block_index <= 3));
        try {
            await collectAndApply(rolled, 1, 6, 1, 6);
            const orphaned = await execution.collect(rolled.db, 4, 6, {});
            rolled.sql.db.prepare('DELETE FROM contract_executions WHERE block_index >= ?').run(4);
            await execution.apply(rolled.db, orphaned, { direction: -1, asOfBlock: 3 });
            await backfill(rebuilt, 3, 2);
            assert.deepStrictEqual(allCounts(rolled), allCounts(rebuilt));
            assert.deepStrictEqual(countRows(rolled, 'exec_method').filter(row => row.bucket === 'poke'), [
                { bucket: 'poke', value: '1', last_index: '2' }
            ]);
            assert.deepStrictEqual(countRows(rolled, 'exec_contract_last'), [
                { bucket: '00000000000000000010', value: '3', last_index: '3' }
            ]);
            assert.strictEqual(countValue(rolled, 'exec_contract_calls', '00000000000000000010'), '2');
            assert.strictEqual(countValue(rolled, 'exec_contract_callers', '00000000000000000010'), '2');
            assert.strictEqual(countRows(rolled, 'exec_pair').length, 2);
        } finally {
            rolled.sql.close();
            rebuilt.sql.close();
        }
    });

    it('keeps the collect and apply statement count fixed from 3 to 300 rows', async function(){
        async function measured(size){
            const rows = Array.from({ length: size }, (_, offset) => {
                const index = offset + 1;
                if(index % 3 === 1) return executionRow(index, {
                    contract_index: index, method_name: 'constructor', caller_id: 1
                });
                return executionRow(index, {
                    contract_index: 100 + (index % 2),
                    method_name: index % 3 === 2 ? 'poke' : 'enter',
                    caller_id: 1 + (index % 3)
                });
            });
            const venue = makeVenue(rows);
            try {
                await collectAndApply(venue, 1, 24, 1, 24);
                assert.strictEqual(venue.texts.filter(text => /FROM contract_executions e/.test(text)).length, 1);
                return venue.statements();
            } finally {
                venue.sql.close();
            }
        }
        assert.strictEqual(await measured(3), await measured(300));
    });
});
