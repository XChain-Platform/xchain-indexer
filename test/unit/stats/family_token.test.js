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
const engine = require('../../../src/stats/engine.js');
const tokenFamily = require('../../../src/stats/families/token.js');

const TABLES = [
    'balances.sql', 'credits.sql', 'debits.sql', 'dispenses.sql',
    'index_statuses.sql', 'tokens.sql', 'actions.sql', 'blocks.sql',
    'stats_counts.sql', 'stats_members.sql', 'stats_token.sql'
];

function makeVenue(){
    const sql = makeMigrationDb(TABLES);
    let statements = [];
    const db = {
        async doQueryStrict(text, args){
            statements.push({ text, args: (args || []).slice() });
            const statement = sql.db.prepare(text);
            if(/^\s*(SELECT|WITH)\b/i.test(text))
                return statement.all(...(args || [])).map(row => Object.assign({}, row));
            statement.run(...(args || []));
            return [];
        }
    };
    return {
        db, sql,
        family: Object.assign({ name: 'token' }, tokenFamily),
        statements: () => statements.slice(),
        resetStatements(){ statements = []; }
    };
}

function familyContext(venue, extra){
    return Object.assign({ families: [venue.family] }, extra || {});
}

function action(venue, block, actionIndex){
    venue.sql.insert('blocks', { block_index: block });
    venue.sql.insert('actions', {
        action_index: actionIndex, block_index: block, action_id: 1
    });
}

function token(venue, tickId, actionIndex, supply){
    venue.sql.insert('tokens', {
        tick_id: tickId, action_index: actionIndex, last_action_index: actionIndex,
        supply: supply == null ? '0' : supply, decimals: 0
    });
}

function credit(venue, actionIndex, addressId, tickId, amount){
    venue.sql.insert('credits', { action_index: actionIndex, address_id: addressId, tick_id: tickId, amount });
}

function debit(venue, actionIndex, addressId, tickId, amount){
    venue.sql.insert('debits', { action_index: actionIndex, address_id: addressId, tick_id: tickId, amount });
}

function dispense(venue, actionIndex, tickId, statusId){
    venue.sql.insert('dispenses', {
        action_index: actionIndex, dispenser_action_index: actionIndex - 1,
        give_tick_id: tickId, give_amount: '1', destination_id: 99,
        status_id: statusId
    });
}

function rebuildBalances(venue){
    venue.sql.db.exec(`DELETE FROM balances;
        INSERT INTO balances (address_id, tick_id, amount)
        SELECT address_id, tick_id,
            SUM(CASE WHEN kind='credit' THEN CAST(amount AS DECIMAL(65,18))
                     ELSE -CAST(amount AS DECIMAL(65,18)) END)
        FROM (
            SELECT address_id, tick_id, amount, 'credit' AS kind FROM credits
            UNION ALL
            SELECT address_id, tick_id, amount, 'debit' AS kind FROM debits
        ) ledger
        WHERE address_id IS NOT NULL AND tick_id IS NOT NULL
        GROUP BY address_id, tick_id
        HAVING SUM(CASE WHEN kind='credit' THEN CAST(amount AS DECIMAL(65,18))
                        ELSE -CAST(amount AS DECIMAL(65,18)) END) != 0`);
}

function setSupply(venue, tickId){
    const rows = venue.sql.rows(`SELECT COALESCE(SUM(amount), 0) AS supply FROM (
        SELECT CAST(amount AS DECIMAL(65,18)) AS amount FROM credits WHERE tick_id=?
        UNION ALL
        SELECT -CAST(amount AS DECIMAL(65,18)) AS amount FROM debits WHERE tick_id=?
    )`, [tickId, tickId]);
    venue.sql.db.prepare('UPDATE tokens SET supply=? WHERE tick_id=?').run(String(rows[0].supply), tickId);
}

function stats(venue){
    return {
        token: venue.sql.rows(
            'SELECT tick_id, holders, dispenses_valid, supply_num FROM stats_token ORDER BY tick_id ASC')
            .map(row => ({
                tick_id: Number(row.tick_id), holders: Number(row.holders),
                dispenses_valid: Number(row.dispenses_valid), supply_num: String(row.supply_num)
            })),
        total: venue.sql.rows(
            "SELECT bucket, value FROM stats_counts WHERE scope='total' ORDER BY bucket ASC")
            .map(row => ({ bucket: row.bucket, value: String(row.value) }))
    };
}

async function refresh(venue, block){
    rebuildBalances(venue);
    for(const row of venue.sql.rows('SELECT tick_id FROM tokens ORDER BY tick_id ASC')) setSupply(venue, row.tick_id);
    await engine.refreshForBlock(venue.db, block, familyContext(venue));
}

async function rebuildStats(venue, block){
    await engine.restartFamily(venue.db, 'token', familyContext(venue));
    await engine.refreshForBlock(venue.db, block, familyContext(venue));
    return stats(venue);
}

async function assertMatchesFreshBackfill(venue, block){
    const incremental = stats(venue);
    const backfilled = await rebuildStats(venue, block);
    assert.deepStrictEqual(incremental, backfilled);
}

describe('token stats family @regression @tier1', function(){
    it('matches a fresh backfill block by block and moves holders through zero', async function(){
        const venue = makeVenue();
        venue.sql.insert('index_statuses', { id: 1, status: 'valid' });
        venue.sql.insert('index_statuses', { id: 2, status: 'invalid' });

        action(venue, 1, 101);
        token(venue, 1, 101, '0');
        credit(venue, 101, 10, 1, '10');
        await refresh(venue, 1);
        assert.strictEqual(stats(venue).token[0].holders, 1);
        await assertMatchesFreshBackfill(venue, 1);

        action(venue, 2, 102);
        credit(venue, 102, 20, 1, '5');
        await refresh(venue, 2);
        assert.strictEqual(stats(venue).token[0].holders, 2);
        await assertMatchesFreshBackfill(venue, 2);

        action(venue, 3, 103);
        debit(venue, 103, 10, 1, '10');
        await refresh(venue, 3);
        assert.strictEqual(stats(venue).token[0].holders, 1);
        await assertMatchesFreshBackfill(venue, 3);

        action(venue, 4, 104);
        credit(venue, 104, 10, 1, '2');
        await refresh(venue, 4);
        assert.strictEqual(stats(venue).token[0].holders, 2);
        await assertMatchesFreshBackfill(venue, 4);

        action(venue, 5, 105);
        dispense(venue, 105, 1, 1);
        await refresh(venue, 5);
        assert.strictEqual(stats(venue).token[0].dispenses_valid, 1);
        await assertMatchesFreshBackfill(venue, 5);

        action(venue, 6, 106);
        token(venue, 2, 106, '0');
        credit(venue, 106, 30, 2, '7');
        dispense(venue, 106, 2, 2);
        await refresh(venue, 6);

        const incremental = stats(venue);
        const backfilled = await rebuildStats(venue, 7);
        assert.deepStrictEqual(incremental, backfilled);
        assert.deepStrictEqual(backfilled.token.map(row => [row.tick_id, row.holders, row.dispenses_valid]), [
            [1, 2, 1], [2, 1, 0]
        ]);
        assert.deepStrictEqual(backfilled.total, [{ bucket: 'tokens', value: '2' }]);
        venue.sql.close();
    });

    it('reverses the last three blocks to the same result as a shorter fresh backfill', async function(){
        const venue = makeVenue();
        venue.sql.insert('index_statuses', { id: 1, status: 'valid' });
        for(let block = 1; block <= 6; block++) action(venue, block, 200 + block);
        token(venue, 1, 201, '0');
        credit(venue, 201, 10, 1, '10');
        credit(venue, 202, 20, 1, '4');
        debit(venue, 203, 10, 1, '10');
        await refresh(venue, 3);

        credit(venue, 204, 10, 1, '3');
        dispense(venue, 205, 1, 1);
        token(venue, 2, 206, '8');
        credit(venue, 206, 30, 2, '8');
        await refresh(venue, 4);
        await refresh(venue, 5);
        await refresh(venue, 6);

        const collected = await engine.collectRange(venue.db, 4, 6, familyContext(venue));
        venue.sql.db.exec(`DELETE FROM dispenses WHERE action_index >= 204;
            DELETE FROM credits WHERE action_index >= 204;
            DELETE FROM debits WHERE action_index >= 204;
            DELETE FROM tokens WHERE action_index >= 204;
            DELETE FROM actions WHERE block_index >= 4;
            DELETE FROM blocks WHERE block_index >= 4`);
        rebuildBalances(venue);
        setSupply(venue, 1);
        await engine.applyRollback(venue.db, collected, 3, familyContext(venue));
        const rolledBack = stats(venue);
        const backfilled = await rebuildStats(venue, 4);
        assert.deepStrictEqual(rolledBack, backfilled);
        assert.deepStrictEqual(backfilled.token.map(row => [row.tick_id, row.holders, row.dispenses_valid]), [
            [1, 1, 0]
        ]);
        assert.deepStrictEqual(backfilled.total, [{ bucket: 'tokens', value: '1' }]);
        venue.sql.close();
    });

    it('normalizes exponent supply exactly before writing stats_token', async function(){
        const venue = makeVenue();
        action(venue, 1, 301);
        token(venue, 1, 301, '1e+21');
        await engine.refreshForBlock(venue.db, 1, familyContext(venue));
        const insert = venue.statements().find(statement =>
            statement.text.startsWith('INSERT INTO stats_token '));
        assert.ok(insert);
        assert.ok(insert.args.includes('1000000000000000000000.000000000000000000'));
        venue.sql.close();
    });

    it('uses the same bulk statement count for 3 and 300 changed pairs', async function(){
        async function measured(size){
            const venue = makeVenue();
            for(let index = 1; index <= size; index++){
                action(venue, 1, 1000 + index);
                token(venue, index, 1000 + index, '1');
                credit(venue, 1000 + index, 5000 + index, index, '1');
                venue.sql.insert('balances', { address_id: 5000 + index, tick_id: index, amount: '1' });
                venue.sql.insert('stats_token', {
                    tick_id: index, holders: 0, dispenses_valid: 0, supply_num: 1, updated_block: 0
                });
            }
            venue.resetStatements();
            const collected = await tokenFamily.collect(venue.db, 1, 1, {});
            await tokenFamily.apply(venue.db, collected, { direction: 1, asOfBlock: 1 });
            const statements = venue.statements();
            assert.strictEqual(statements.some(statement =>
                /address_id\s*=\s*\?\s+AND\s+tick_id\s*=\s*\?/i.test(statement.text)), false);
            assert.strictEqual(statements.some(statement =>
                /WHERE\s+(?:\w+\.)?tick_id\s*=\s*\?/i.test(statement.text)), false);
            assert.ok(statements.find(statement => /address_id IN \(/.test(statement.text)).args.length >= size * 2);
            venue.sql.close();
            return statements.length;
        }
        assert.strictEqual(await measured(3), await measured(300));
    });
});
