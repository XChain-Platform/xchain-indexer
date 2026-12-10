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
 ********************************************************************/

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { toSqlite } = require('../../helpers/sqlMigrationDb.js');

let family;
let previousCoin;
let previousNetwork;

const SQL_DIR = path.join(__dirname, '..', '..', '..', 'src', 'sql');
const TABLES = [
    'stats_counts.sql',
    'stats_members.sql',
    'contracts.sql',
    'contract_stakes.sql',
    'actions.sql',
    'transactions.sql',
    'blocks.sql',
    'index_statuses.sql',
];

function makeVenue(){
    const { DatabaseSync } = require('node:sqlite');
    const sql = new DatabaseSync(':memory:');
    for(const file of TABLES){
        const ddl = toSqlite(fs.readFileSync(path.join(SQL_DIR, file), 'utf8'))
            .replace(/^\s*CREATE\s+FULLTEXT\s+INDEX[^;]*;\s*$/gim, '');
        sql.exec(ddl);
    }
    let statements = 0;
    const db = {
        async doQueryStrict(statement, args){
            statements += 1;
            const prepared = sql.prepare(statement);
            if(/^\s*(SELECT|WITH)\b/i.test(statement))
                return prepared.all(...(args || [])).map(row => Object.assign({}, row));
            prepared.run(...(args || []));
            return [];
        },
    };
    function insert(table, row){
        const columns = Object.keys(row);
        sql.prepare(
            `INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`
        ).run(...columns.map(column => row[column]));
    }
    return {
        db,
        insert,
        rows(statement, args){
            return sql.prepare(statement).all(...(args || [])).map(row => Object.assign({}, row));
        },
        reset(){ statements = 0; },
        statements(){ return statements; },
        close(){ sql.close(); },
    };
}

function codeHash(index){
    if(index < 4) return 'shared';
    if(index < 16) return 'hash-' + String(index - 3).padStart(2, '0');
    return 'hash-' + String(index - 15).padStart(2, '0');
}

function seed(venue, contractCount = 20, withStakes = true, compactVariety = false){
    venue.insert('index_statuses', { id: 1, status: 'valid' });
    venue.insert('index_statuses', {
        id: 2, status: 'invalid: insufficient fee (native coin output required)'
    });
    for(let block = 1; block <= contractCount; block++){
        venue.insert('blocks', { id: block, block_index: block, block_time: 1700000000 + block });
        const offset = block - 1;
        const actionIndex = 100 + block;
        const actionBlock = block === 10 ? 3 : block;
        venue.insert('transactions', {
            tx_index: actionIndex, block_index: actionBlock, tx_hash_id: actionIndex,
            source_id: (offset % 3) + 1, fee: 1, data: 'DEPLOY'
        });
        venue.insert('actions', {
            action_index: actionIndex, block_index: actionBlock, tx_index: actionIndex,
            tx_vout: 0, action_id: 1, action_format: 0, source_id: (offset % 3) + 1
        });
        venue.insert('contracts', {
            action_index: actionIndex,
            source_id: (offset % 3) + 1,
            code: 'contract-' + block,
            code_hash: codeHash(offset),
            api_version: 1,
            status_id: compactVariety ? (block === 2 ? 2 : 1) : (block <= 14 ? 1 : 2),
            block_index: block,
            cooldown_blocks: compactVariety ? (block === 1 ? 10 : null) : (block <= 7 ? 10 : null),
            slash_destination_id: null,
            meta_name: null,
            meta_description: null,
            meta_version: null,
            meta_json: compactVariety
                ? (block === 1 ? '{"ownerWithdraw":true}' : '{}')
                : (block <= 5 ? '{"ownerWithdraw":true}' : '{}'),
        });
    }
    if(!withStakes) return;
    for(const [position, block] of [2, 5, 18, 20].entries()){
        if(block > contractCount) continue;
        const actionIndex = 1001 + position;
        venue.insert('transactions', {
            tx_index: actionIndex, block_index: block, tx_hash_id: actionIndex,
            source_id: 1, fee: 1, data: 'STAKE'
        });
        venue.insert('actions', {
            action_index: actionIndex, block_index: block, tx_index: actionIndex,
            tx_vout: 0, action_id: 2, action_format: 3, source_id: 1
        });
        venue.insert('contract_stakes', {
            action_index: actionIndex,
            source_id: 1,
            version: 3,
            signing_pubkey_id: position + 1,
            target_contract_index: 101,
            tick_id: 1,
            amount: '1',
            status_id: 1,
            block_index: block,
            activation_block: block,
            deactivation_block: null,
        });
    }
}

async function refresh(venue, from, to, direction = 1){
    const keys = await family.collect(venue.db, from, to, { cursor: null });
    await family.apply(venue.db, keys, { asOfBlock: to, direction });
    return keys;
}

function counts(venue){
    return venue.rows(
        `SELECT scope, bucket, value
         FROM stats_counts
         WHERE scope <> 'meta'
         ORDER BY scope ASC, bucket ASC`
    ).map(row => ({
        scope: row.scope,
        bucket: row.bucket,
        value: String(row.value),
    }));
}

function total(venue, bucket){
    const rows = venue.rows(
        'SELECT value FROM stats_counts WHERE scope=? AND bucket=?', ['total', bucket]);
    return rows.length ? Number(rows[0].value) : 0;
}

describe('contract stats family @regression @tier1', function(){
    before(function(){
        previousCoin = process.env.INDEXER_COIN;
        previousNetwork = process.env.INDEXER_NETWORK;
        process.env.INDEXER_COIN = 'TDOGE';
        process.env.INDEXER_NETWORK = 'testnet';
        family = require('../../../src/stats/families/contract.js');
    });

    after(function(){
        if(previousCoin === undefined) delete process.env.INDEXER_COIN;
        else process.env.INDEXER_COIN = previousCoin;
        if(previousNetwork === undefined) delete process.env.INDEXER_NETWORK;
        else process.env.INDEXER_NETWORK = previousNetwork;
    });

    it('pins the explorer owner-withdraw declaration predicate byte for byte in behavior', function(){
        for(const value of [null, undefined, '', 'null', '[]', 'true', '1', '{',
            '{}', '{"ownerWithdraw":false}', '{"ownerWithdraw":"true"}', '{"ownerWithdraw":1}']){
            assert.strictEqual(family.declaresOwnerWithdraw(value), false, String(value));
        }
        assert.strictEqual(family.declaresOwnerWithdraw('{"ownerWithdraw":true}'), true);
        assert.strictEqual(family.declaresOwnerWithdraw('{"ownerWithdraw":true,"other":1}'), true);
    });

    it('builds the TDOGE-shaped totals and orders code templates by deployments then newest', async function(){
        const venue = makeVenue();
        try {
            seed(venue);
            await refresh(venue, 1, 20);
            assert.strictEqual(total(venue, 'contracts'), 20);
            assert.strictEqual(total(venue, 'contracts_valid'), 14);
            assert.strictEqual(total(venue, 'contract_deployers'), 3);
            assert.strictEqual(total(venue, 'contract_code_hashes'), 13);
            assert.strictEqual(total(venue, 'contract_stakes'), 4);
            assert.strictEqual(venue.rows(
                `SELECT value FROM stats_counts
                 WHERE scope='contract_status'
                   AND bucket='invalid: insufficient fee (native coin output required)'`
            )[0].value, 6);
            assert.strictEqual(venue.rows(
                `SELECT value FROM stats_counts
                 WHERE scope='contract_feature' AND bucket='cooldown'`
            )[0].value, 7);

            const templates = venue.rows(
                `SELECT bucket, value, last_index FROM stats_counts
                 WHERE scope='contract_code'
                 ORDER BY value DESC, last_index DESC, bucket ASC`
            );
            assert.deepStrictEqual(
                templates.slice(0, 5).map(row => [row.bucket, Number(row.value), Number(row.last_index)]),
                [
                    ['shared', 4, 104],
                    ['hash-04', 2, 120],
                    ['hash-03', 2, 119],
                    ['hash-02', 2, 118],
                    ['hash-01', 2, 117],
                ]
            );
        } finally {
            venue.close();
        }
    });

    it('counts a deferred deployment at its later write block under its older action index', async function(){
        const venue = makeVenue();
        try {
            seed(venue);
            venue.insert('contracts', {
                action_index: 9998, source_id: 1, code: 'orphan', code_hash: 'orphan',
                api_version: 1, status_id: 1, block_index: 10, cooldown_blocks: null,
                slash_destination_id: null, meta_name: null, meta_description: null,
                meta_version: null, meta_json: '{}'
            });
            venue.insert('contract_stakes', {
                action_index: 9999, source_id: 1, version: 3, signing_pubkey_id: 9,
                target_contract_index: 101, tick_id: 1, amount: '1', status_id: 1,
                block_index: 10, activation_block: 10, deactivation_block: null
            });
            const oldBlock = await family.collect(venue.db, 3, 3, { cursor: null });
            const laterBlock = await family.collect(venue.db, 10, 10, { cursor: null });
            assert.ok(!oldBlock.contractIndexes.includes('110'));
            assert.ok(laterBlock.contractIndexes.includes('110'));
            assert.ok(!laterBlock.contractIndexes.includes('9998'));
            assert.ok(!laterBlock.stakeIndexes.includes('9999'));
            await family.apply(venue.db, laterBlock, { asOfBlock: 10, direction: 1 });
            const deferred = venue.rows(
                `SELECT buckets FROM stats_members
                 WHERE scope='contract' AND entity_id='110'`
            )[0];
            const timeBucket = deferred.buckets.split('\n')
                .find(bucket => bucket.startsWith('contract_nooptin_time:'));
            assert.strictEqual(timeBucket, 'contract_nooptin_time:001700000010');
            assert.notStrictEqual(timeBucket, 'contract_nooptin_time:001700000003');
        } finally {
            venue.close();
        }
    });

    it('makes a three-block rollback identical to a backfill of the shorter chain', async function(){
        const rolledBack = makeVenue();
        const shorter = makeVenue();
        try {
            seed(rolledBack);
            await refresh(rolledBack, 1, 20);
            const removed = await family.collect(rolledBack.db, 18, 20, { cursor: null });
            rolledBack.rows('DELETE FROM contract_stakes WHERE block_index BETWEEN 18 AND 20');
            rolledBack.rows('DELETE FROM contracts WHERE block_index BETWEEN 18 AND 20');
            await family.apply(rolledBack.db, removed, { asOfBlock: 17, direction: -1 });

            seed(shorter, 17);
            await refresh(shorter, 1, 17);
            assert.deepStrictEqual(counts(rolledBack), counts(shorter));
            assert.deepStrictEqual(
                rolledBack.rows('SELECT scope, entity_id, state, buckets FROM stats_members ORDER BY scope, entity_id'),
                shorter.rows('SELECT scope, entity_id, state, buckets FROM stats_members ORDER BY scope, entity_id')
            );
        } finally {
            rolledBack.close();
            shorter.close();
        }
    });

    it('walks contracts before contract stakes in bounded backfill batches', async function(){
        const venue = makeVenue();
        try {
            seed(venue);
            let cursor = '0';
            const contracts = [];
            const stakes = [];
            let done = false;
            for(let turn = 0; turn < 20 && !done; turn++){
                const batch = await family.backfillBatch(venue.db, cursor, 7);
                contracts.push(...batch.keys.contractIndexes);
                stakes.push(...batch.keys.stakeIndexes);
                cursor = batch.nextCursor;
                done = batch.done;
                if(stakes.length) assert.strictEqual(contracts.length, 20);
            }
            assert.strictEqual(done, true);
            assert.strictEqual(contracts.length, 20);
            assert.deepStrictEqual(stakes, ['1001', '1002', '1003', '1004']);
        } finally {
            venue.close();
        }
    });

    it('keeps the statement count constant from 3 to 300 contracts', async function(){
        async function measured(size){
            const venue = makeVenue();
            try {
                seed(venue, size, false, true);
                venue.reset();
                await refresh(venue, 1, size);
                return venue.statements();
            } finally {
                venue.close();
            }
        }
        assert.strictEqual(await measured(3), await measured(300));
    });
});
