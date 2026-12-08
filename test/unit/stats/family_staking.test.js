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

const family = require('../../../src/stats/families/staking.js');
const { makeMigrationDb } = require('../../helpers/sqlMigrationDb.js');

const TABLES = [
    'index_statuses.sql', 'actions.sql', 'blocks.sql', 'stakes.sql', 'unstakes.sql',
    'capability_slash_debits.sql', 'attest_validator_stats.sql',
    'stats_counts.sql', 'stats_members.sql'
];
const AUGUST_2026 = Date.UTC(2026, 7, 12) / 1000;

function venue(){
    const sql = makeMigrationDb(TABLES);
    const calls = [];
    const db = {
        async doQueryStrict(statement, args){
            calls.push({ statement: String(statement).replace(/\s+/g, ' ').trim(), args: args || [] });
            const prepared = sql.db.prepare(statement);
            if(/^\s*(SELECT|WITH)\b/i.test(statement))
                return prepared.all(...(args || [])).map(row => Object.assign({}, row));
            prepared.run(...(args || []));
            return [];
        }
    };
    function status(name){
        const found = sql.db.prepare('SELECT id FROM index_statuses WHERE status=?').get(name);
        if(found) return Number(found.id);
        sql.insert('index_statuses', { status: name });
        return Number(sql.db.prepare('SELECT id FROM index_statuses WHERE status=?').get(name).id);
    }
    function block(index){
        sql.insert('blocks', { block_index: index, block_time: AUGUST_2026 + index });
    }
    function action(index, blockIndex){
        sql.insert('actions', { action_index: index, block_index: blockIndex, action_id: 1 });
    }
    return {
        sql, db, calls, status, block, action,
        reset(){ calls.length = 0; },
        close(){ sql.close(); }
    };
}

function countMap(v, scope){
    return Object.fromEntries(v.sql.rows(
        'SELECT bucket, value FROM stats_counts WHERE scope=? ORDER BY bucket ASC', [scope]
    ).map(row => [String(row.bucket), Number(row.value)]));
}

function logicalSnapshot(v){
    return {
        counts: v.sql.rows('SELECT scope, bucket, value FROM stats_counts WHERE scope<>? ORDER BY scope, bucket', ['meta'])
            .map(row => [row.scope, row.bucket, String(row.value)]),
        members: v.sql.rows('SELECT scope, entity_id, state, buckets FROM stats_members ORDER BY scope, entity_id')
            .map(row => [row.scope, String(row.entity_id), row.state, row.buckets])
    };
}

function sourceReadIsBounded(statement){
    const normalized = String(statement).replace(/\s+/g, ' ').trim();
    const branches = normalized.split(/\bUNION\b/i).filter(branch =>
        /\b(?:stakes|unstakes|attest_validator_stats)\b/i.test(branch));
    const indexedBound = /\bWHERE\b.*\b(?:signing_pubkey_id|action_index|id)\s+IN\s*\(/i;
    const rangeBound = /\bWHERE\b.*\b(?:activation_block|deactivation_block|cooldown_end_block|last_updated_block|block_index)\s+BETWEEN\s+\?\s+AND\s+\?/i;
    const naturalKeyBound = /\bWHERE\b.*\bvalidator_pubkey\s*=\s*\?.*\bprovider_id\s*=\s*\?/i;
    return branches.every(branch => indexedBound.test(branch) || rangeBound.test(branch) ||
        naturalKeyBound.test(branch));
}

async function backfill(v, tip, limit = 5){
    let cursor = '0';
    for(let turn = 0; turn < 100; turn += 1){
        const batch = await family.backfillBatch(v.db, cursor, limit, { asOfBlock: tip });
        await family.apply(v.db, batch.keys, { asOfBlock: tip, backfill: true });
        cursor = String(batch.nextCursor);
        if(batch.done) return;
    }
    throw new Error('staking backfill did not finish');
}

function seedTbtc(v){
    const valid = v.status('valid');
    const invalid = v.status('invalid: malformed stake');
    const completed = v.status('completed');
    for(let index = 1; index <= 30; index += 1) v.block(index);
    for(let index = 1; index <= 19; index += 1){
        v.action(index, index);
        const isInvalid = index === 19;
        const active = index <= 12;
        v.sql.insert('stakes', {
            action_index: index,
            source_id: isInvalid ? 99 : ((index - 1) % 13) + 1,
            version: index <= 13 ? 1 : 2,
            signing_pubkey_id: isInvalid ? 0 : ((index - 1) % 7) + 1,
            amount: '100',
            status_id: isInvalid ? invalid : valid,
            block_index: index,
            activation_block: index,
            deactivation_block: !isInvalid && !active ? 20 : null
        });
    }
    for(let offset = 0; offset < 7; offset += 1){
        const actionIndex = 101 + offset;
        v.action(actionIndex, 10 + offset);
        v.sql.insert('unstakes', {
            action_index: actionIndex,
            source_id: offset + 1,
            signing_pubkey_id: (offset % 7) + 1,
            cooldown_end_block: 20 + offset,
            amount: '25',
            status_id: offset < 6 ? completed : invalid,
            block_index: 10 + offset
        });
    }
    v.sql.insert('attest_validator_stats', {
        validator_pubkey: 'aa', provider_id: 'http_get', fulfilled_count: 9,
        missed_count: 1, slashed_count: 0, quality_score: 0.9, last_updated_block: 29
    });
    v.sql.insert('attest_validator_stats', {
        validator_pubkey: 'bb', provider_id: 'http_get', fulfilled_count: 4,
        missed_count: 2, slashed_count: 1, quality_score: 0.5, last_updated_block: 30
    });
}

function seedScale(v, untouched){
    const valid = v.status('valid');
    v.block(1);
    v.block(10);
    v.action(1, 1);
    v.sql.insert('stakes', {
        action_index: 1, source_id: 1, version: 1, signing_pubkey_id: 1,
        amount: '10', status_id: valid, block_index: 1, activation_block: 10,
        deactivation_block: null
    });
    for(let index = 0; index < untouched; index += 1){
        const actionIndex = 1000 + index;
        v.action(actionIndex, 1);
        v.sql.insert('stakes', {
            action_index: actionIndex, source_id: index + 2, version: 1,
            signing_pubkey_id: index + 2, amount: '1', status_id: valid,
            block_index: 1, activation_block: 1, deactivation_block: null
        });
    }
}

describe('staking stats family @regression @tier1', function(){
    it('backfills the TBTC-shaped stake, unstake and attestation buckets', async function(){
        const v = venue();
        try {
            seedTbtc(v);
            await backfill(v, 30, 4);
            assert.deepStrictEqual(countMap(v, 'stake_rows'), {
                active: 12, all: 19, deactivated: 6, invalid: 1
            });
            assert.deepStrictEqual(countMap(v, 'stake_amount'), {
                active: 1200, deactivated: 600, invalid: 100
            });
            assert.deepStrictEqual(countMap(v, 'unstake_rows'), { completed: 6, invalid: 1 });
            assert.deepStrictEqual(countMap(v, 'unstake_amount'), { completed: 150, invalid: 25 });
            assert.deepStrictEqual(countMap(v, 'total'), {
                attest_validators: 2,
                stake_active_signing_keys: 7,
                stake_signing_keys: 7,
                stakers: 13
            });
            assert.deepStrictEqual(countMap(v, 'attest'), { fulfilled: 13, missed: 3, slashed: 1 });
            assert.deepStrictEqual(Object.keys(countMap(v, 'attest_quality')),
                ['0000000.5000', '0000000.9000']);
        } finally {
            v.close();
        }
    });

    it('moves an arriving activation and expands only that signing key', async function(){
        const v = venue();
        try {
            seedScale(v, 20);
            await family.apply(v.db, { stakeKeys: [1], stakeActions: [1] }, { asOfBlock: 9 });
            assert.deepStrictEqual(countMap(v, 'stake_rows'), { all: 1, pending: 1 });
            v.reset();
            const keys = await family.collect(v.db, 10, 10, { asOfBlock: 10 });
            assert.deepStrictEqual(keys.stakeKeys, ['1']);
            await family.apply(v.db, keys, { asOfBlock: 10 });
            assert.deepStrictEqual(countMap(v, 'stake_rows'), { active: 1, all: 1 });
            const memberRead = v.calls.find(call => /FROM stakes s/.test(call.statement));
            assert.deepStrictEqual(memberRead.args, ['1']);
        } finally {
            v.close();
        }
    });

    it('refreshes an unstake key and a slash target without scanning other keys', async function(){
        const v = venue();
        try {
            const valid = v.status('valid');
            v.block(1);
            v.block(10);
            v.block(11);
            for(const index of [1, 2]){
                v.action(index, 1);
                v.sql.insert('stakes', {
                    action_index: index, source_id: index, version: 1, signing_pubkey_id: index,
                    amount: index === 1 ? '100' : '50', status_id: valid, block_index: 1,
                    activation_block: 1, deactivation_block: index === 1 ? 10 : null
                });
            }
            await family.apply(v.db, { stakeKeys: [1, 2], stakeActions: [1, 2] }, { asOfBlock: 9 });
            v.action(100, 10);
            v.sql.insert('unstakes', {
                action_index: 100, source_id: 1, signing_pubkey_id: 1, cooldown_end_block: 20,
                amount: '100', status_id: valid, block_index: 10
            });
            let keys = await family.collect(v.db, 10, 10, { asOfBlock: 10 });
            assert.deepStrictEqual(keys.stakeKeys, ['1']);
            assert.deepStrictEqual(keys.unstakes, ['100']);
            await family.apply(v.db, keys, { asOfBlock: 10 });
            assert.deepStrictEqual(countMap(v, 'stake_rows'), { active: 1, all: 2, deactivated: 1 });
            assert.deepStrictEqual(countMap(v, 'unstake_rows'), { cooling: 1 });

            v.sql.db.prepare('UPDATE stakes SET amount=? WHERE action_index=?').run('0', 2);
            v.sql.insert('capability_slash_debits', {
                slash_action_index: 200, target_table: 'stakes', stake_action_index: 2,
                prev_amount: '50', amount: '50', block_index: 11
            });
            keys = await family.collect(v.db, 11, 11, { asOfBlock: 11 });
            assert.deepStrictEqual(keys.stakeKeys, ['2']);
            await family.apply(v.db, keys, { asOfBlock: 11 });
            assert.strictEqual(countMap(v, 'stake_amount').active, undefined);
        } finally {
            v.close();
        }
    });

    it('makes a three-block rollback logically equal a shorter-chain backfill', async function(){
        function story(v, end, attestId){
            const valid = v.status('valid');
            const completed = v.status('completed');
            for(let block = 1; block <= end; block += 1) v.block(block);
            v.action(1, 1);
            v.sql.insert('stakes', {
                action_index: 1, source_id: 1, version: 1, signing_pubkey_id: 1,
                amount: '100', status_id: valid, block_index: 1, activation_block: 1,
                deactivation_block: end >= 4 ? 4 : null
            });
            v.sql.insert('attest_validator_stats', {
                id: attestId,
                validator_pubkey: 'cc', provider_id: 'http_get', fulfilled_count: end >= 4 ? 2 : 1,
                missed_count: 0, slashed_count: 0, quality_score: 1,
                last_updated_block: end >= 4 ? 4 : 1
            });
            if(end >= 3){
                v.action(2, 3);
                v.sql.insert('stakes', {
                    action_index: 2, source_id: 2, version: 2, signing_pubkey_id: 2,
                    amount: end >= 5 ? '0' : '50', status_id: valid, block_index: 3,
                    activation_block: 4, deactivation_block: null
                });
            }
            if(end >= 4){
                v.action(10, 4);
                v.sql.insert('unstakes', {
                    action_index: 10, source_id: 1, signing_pubkey_id: 1, cooldown_end_block: 5,
                    amount: '100', status_id: completed, block_index: 4
                });
            }
            if(end >= 5) v.sql.insert('capability_slash_debits', {
                slash_action_index: 20, target_table: 'stakes', stake_action_index: 2,
                prev_amount: '50', amount: '50', block_index: 5
            });
        }

        const rolled = venue();
        const short = venue();
        try {
            story(rolled, 5, 1);
            await backfill(rolled, 5, 2);
            const collected = await family.collect(rolled.db, 3, 5, { asOfBlock: 5 });
            rolled.sql.db.exec(
                'DELETE FROM capability_slash_debits WHERE block_index>=3;' +
                'DELETE FROM attest_validator_stats WHERE last_updated_block>=3;' +
                'DELETE FROM unstakes WHERE block_index>=3;' +
                'DELETE FROM stakes WHERE block_index>=3;' +
                'UPDATE stakes SET deactivation_block=NULL WHERE deactivation_block>=3;' +
                'DELETE FROM actions WHERE block_index>=3;' +
                'DELETE FROM blocks WHERE block_index>=3;'
            );
            rolled.sql.insert('attest_validator_stats', {
                id: 2, validator_pubkey: 'cc', provider_id: 'http_get', fulfilled_count: 1,
                missed_count: 0, slashed_count: 0, quality_score: 1, last_updated_block: 1
            });
            await family.apply(rolled.db, collected, { asOfBlock: 2, direction: 1 });

            story(short, 2, 2);
            await backfill(short, 2, 2);
            assert.deepStrictEqual(logicalSnapshot(rolled), logicalSnapshot(short));
        } finally {
            rolled.close();
            short.close();
        }
    });

    it('refreshes a full attestation dump by local ids and removes missing members', async function(){
        const v = venue();
        try {
            v.sql.insert('attest_validator_stats', {
                validator_pubkey: 'aa', provider_id: 'http_get', fulfilled_count: 1,
                missed_count: 0, slashed_count: 0, quality_score: 1, last_updated_block: 1
            });
            v.sql.insert('attest_validator_stats', {
                validator_pubkey: 'bb', provider_id: 'http_get', fulfilled_count: 2,
                missed_count: 0, slashed_count: 0, quality_score: 1, last_updated_block: 1
            });
            v.sql.insert('attest_validator_stats', {
                validator_pubkey: 'cc', provider_id: 'http_get', fulfilled_count: 4,
                missed_count: 0, slashed_count: 0, quality_score: 1, last_updated_block: 1
            });
            await backfill(v, 1, 10);
            v.sql.db.prepare('UPDATE attest_validator_stats SET fulfilled_count=3 WHERE validator_pubkey=?').run('bb');
            v.sql.db.prepare('DELETE FROM attest_validator_stats WHERE validator_pubkey=?').run('cc');
            const rows = v.sql.rows('SELECT * FROM attest_validator_stats');
            v.reset();
            const keys = await family.keysFromDump('attest_validator_stats', rows, { db: v.db });
            assert.deepStrictEqual(keys, [2, 3]);
            assert.strictEqual(v.calls.filter(call =>
                /FROM attest_validator_stats\s+WHERE \(validator_pubkey=\? AND provider_id=\?\)/.test(
                    call.statement)).length, 1);
            assert.strictEqual(v.calls.filter(call =>
                /FROM stats_members WHERE scope=\? ORDER BY entity_id ASC/.test(call.statement)).length, 1);
            v.reset();
            await family.apply(v.db, keys, { asOfBlock: 2 });
            const refreshRead = v.calls.find(call => /FROM attest_validator_stats\s+WHERE id IN/.test(call.statement));
            assert.deepStrictEqual(refreshRead.args, ['2', '3']);
            assert.strictEqual(v.calls.filter(call =>
                /FROM stats_members WHERE scope=\? ORDER BY entity_id ASC/.test(call.statement)).length, 0);
            assert.deepStrictEqual(countMap(v, 'attest'), { fulfilled: 4 });
            assert.deepStrictEqual(countMap(v, 'total'), { attest_validators: 2 });
        } finally {
            v.close();
        }
    });

    it('keeps statement count constant and every source read bounded', async function(){
        async function measured(size){
            const v = venue();
            try {
                seedScale(v, size);
                v.reset();
                const keys = await family.collect(v.db, 10, 10, { asOfBlock: 10 });
                await family.apply(v.db, keys, { asOfBlock: 10 });
                for(const call of v.calls){
                    if(!/^SELECT\b/i.test(call.statement)) continue;
                    if(!/\b(stakes|unstakes|attest_validator_stats)\b/.test(call.statement)) continue;
                    assert.strictEqual(sourceReadIsBounded(call.statement), true, call.statement);
                }
                return v.calls.length;
            } finally {
                v.close();
            }
        }
        assert.strictEqual(sourceReadIsBounded('SELECT action_index FROM stakes'), false);
        assert.strictEqual(await measured(20), await measured(2000));
    });
});
