'use strict';

/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 ********************************************************************/

// The contract delegation slot bound against real MariaDB: stacked replacements, final and
// partial unstakes, revokes and reorgs run through the source writers, and the per-block
// materialization pass is measured in handler reads at two stack depths on each side of
// the gate.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');
const sinon = require('sinon');
const Database = require('../../../src/db');
const ProtocolChanges = require('../../../src/protocol_changes');
const Utility = require('../../../src/utility');
const gateRegistry = require('../../../src/consensus/gate_registry');
const rollbackFlips = require('../../../src/db/rollback/in_place_flips.js');
const { getTestConfig } = require('../../fixtures/config');
const dbs = require('../setup/db-connection');

const SQL_DIR = path.resolve(__dirname, '../../../src/sql');
const TABLES = ['index_statuses', 'contract_stakes', 'contract_unstakes', 'contract_delegations',
    'contract_delegation_rotations', 'stakes', 'unstakes', 'delegations'];
const VALID = 1, PENDING = 2, DELAY = 6, ORIGINAL_KEY = 999, STAKE = 900000, COOLDOWN = 900001;
const GATE = 'contract_delegation_slot_bound_activation.CONTRACT_DELEGATION_SLOT_BOUND_ACTIVATION';
const STATEMENTS = ['governing', 'governed stakes', 'governed cooldowns', 'stake reverts', 'cooldown reverts'];
const MEASURE_TABLES = ['contract_delegations', 'contract_stakes', 'contract_unstakes',
    'contract_delegation_rotations'];

let conn;
const q = (sql, args) => conn.query(sql, args);

async function loadSchema() {
    for (const table of TABLES) {
        const sql = fs.readFileSync(path.join(SQL_DIR, table + '.sql'), 'utf8').replace(/--[^\n]*/g, '');
        for (let stmt of sql.split(';')) if ((stmt = stmt.trim())) await q(stmt);
    }
    await q("INSERT INTO index_statuses (id,status) VALUES (1,'valid'),(2,'pending')");
}

async function clear() {
    for (const table of TABLES.slice(1)) await q('DELETE FROM ' + table);
}

async function handlerReads() {
    const rows = await q("SHOW SESSION STATUS LIKE 'Handler_read%'");
    return rows.reduce((sum, row) => sum + Number(row.Value), 0);
}

function makeDb() {
    const config = Object.assign({}, getTestConfig(), { NETWORK: 'regtest', COIN: 'BTC' });
    const util = new Utility(config);
    const host = { config, util, decoderDb: { getBlockTime: async () => 0 }, actions: {} };
    host.actions.protocolChanges = new ProtocolChanges(host);
    const db = Object.create(Database.prototype);
    Object.assign(db, { config, util, indexer: host, trace: null });
    db.getStatusId = async name => name === 'valid' ? VALID : name === 'pending' ? PENDING : null;
    db.doQuery = async (sql, args) => {
        if (!db.trace || !/^\s*SELECT/i.test(sql)) return q(sql, args);
        const before = await handlerReads();
        const rows = await q(sql, args);
        db.trace.push((await handlerReads()) - before);
        return rows;
    };
    return db;
}

// One slot (contract 42, source 1, tick 1) backed by one stake row and one cooldown row,
// then `count` DELEGATE v1 replacements, `perBlock` to a block, each materialized at its
// activation block.
async function stackSlot(db, count, bounded, perBlock = 1) {
    await clear();
    await q(`INSERT INTO contract_stakes (action_index,source_id,version,signing_pubkey_id,
        target_contract_index,tick_id,amount,status_id,block_index,activation_block,deactivation_block)
        VALUES (?,1,3,?,42,1,'1',1,1,1,NULL)`, [STAKE, ORIGINAL_KEY]);
    await q(`INSERT INTO contract_unstakes (action_index,source_id,signing_pubkey_id,target_contract_index,
        tick_id,cooldown_end_block,amount,status_id,block_index) VALUES (?,1,?,42,1,100000,'1',?,2)`,
    [COOLDOWN, ORIGINAL_KEY, PENDING]);
    let activation = 0;
    for (let k = 1; k <= count; k++) {
        const block = 10 + Math.ceil(k / perBlock);
        activation = block + DELAY;
        if (bounded) await db.retireSupersededContractDelegations(activation, 42, 1, 1, VALID, k);
        await q(`INSERT INTO contract_delegations (action_index,source_id,signing_pubkey_id,
            target_contract_index,tick_id,status_id,block_index,activation_block,deactivation_block)
            VALUES (?,1,?,42,1,1,?,?,NULL)`, [k, 1000 + k, block, activation]);
        await db.materializeContractDelegations(activation);
    }
    return activation;
}

async function measureQuietBlock(db, block) {
    await q('ANALYZE TABLE ' + MEASURE_TABLES.join(','));
    const samples = [];
    for (let sample = 0; sample < 5; sample++) {
        db.trace = [];
        const applied = await db.materializeContractDelegations(block);
        const reads = db.trace;
        db.trace = null;
        assert.deepStrictEqual(applied, [], 'nothing matures on the measured block');
        assert.strictEqual(reads.length, STATEMENTS.length, 'one read per materialization statement');
        samples.push(reads);
    }
    return STATEMENTS.map((unused, i) => Math.min(...samples.map(reads => reads[i])));
}

async function stakeKeys() {
    const stake = await q('SELECT signing_pubkey_id FROM contract_stakes WHERE action_index=?', [STAKE]);
    const cooldown = await q('SELECT signing_pubkey_id FROM contract_unstakes WHERE action_index=?', [COOLDOWN]);
    return [Number(stake[0].signing_pubkey_id), Number(cooldown[0].signing_pubkey_id)];
}

async function openRows(block) {
    const rows = await q(`SELECT action_index FROM contract_delegations
        WHERE deactivation_block IS NULL OR deactivation_block > ? ORDER BY action_index`, [block]);
    return rows.map(row => Number(row.action_index));
}

describe('contract delegation slot bound on real MariaDB @regression @tier3', function () {
    this.timeout(600000);
    let db;
    before(async function () {
        await dbs.createDatabases(__filename);
        conn = await mariadb.createConnection({ host: dbs.DB_HOST, port: dbs.DB_PORT,
            user: dbs.DB_USER, password: dbs.DB_PASS, database: dbs.INDEXER_DB });
        await loadSchema();
        db = makeDb();
    });
    after(async function () {
        if (conn) await conn.end();
        await dbs.closeAll();
    });
    afterEach(function () { sinon.restore(); });

    it('keeps one live delegation per slot and flat per-block reads above the gate', async function () {
        assert.strictEqual(gateRegistry.activeAt(GATE, 'regtest', 'BTC', 0, null), true);
        const reads = {};
        for (const count of [32, 512]) {
            const last = await stackSlot(db, count, true);
            assert.deepStrictEqual(await openRows(last), [count], 'only the newest row stays open');
            assert.deepStrictEqual(await stakeKeys(), [1000 + count, 1000 + count]);
            reads[count] = await measureQuietBlock(db, last + 3);
        }
        STATEMENTS.forEach((name, i) => assert.ok(reads[512][i] <= reads[32][i],
            `${name} reads ${reads[512][i]} at 512 stacked against ${reads[32][i]} at 32`));
    });

    it('keeps one live delegation when replacements share a block above the gate', async function () {
        const reads = {};
        for (const count of [32, 512]) {
            const last = await stackSlot(db, count, true, 2);
            assert.deepStrictEqual(await openRows(last), [count], 'only the newest row stays open');
            assert.deepStrictEqual(await stakeKeys(), [1000 + count, 1000 + count]);
            reads[count] = await measureQuietBlock(db, last + 3);
        }
        STATEMENTS.forEach((name, i) => assert.ok(reads[512][i] <= reads[32][i],
            `${name} reads ${reads[512][i]} at 512 paired against ${reads[32][i]} at 32`));
    });

    it('lets stacked delegations grow the per-block reads below the gate', async function () {
        const reads = {};
        for (const count of [32, 512]) {
            const last = await stackSlot(db, count, false);
            assert.strictEqual((await openRows(last)).length, count, 'legacy rows all stay open');
            reads[count] = await measureQuietBlock(db, last + 3);
        }
        for (const i of [0, 1, 2]) assert.ok(reads[512][i] > reads[32][i] + 400,
            `${STATEMENTS[i]} reads ${reads[512][i]} at 512 against ${reads[32][i]} at 32`);
    });

    it('restores the original stake key when the live delegation is revoked above the gate', async function () {
        const reads = {};
        for (const count of [32, 512]) {
            const last = await stackSlot(db, count, true);
            await db.deactivateContractDelegation(last + 1 + DELAY, 42, 1000 + count, 1, VALID);
            const applied = await db.materializeContractDelegations(last + 1 + DELAY);
            assert.strictEqual(applied.length, 2, 'the stake row and the cooldown row revert');
            assert.deepStrictEqual(await stakeKeys(), [ORIGINAL_KEY, ORIGINAL_KEY]);
            reads[count] = await measureQuietBlock(db, last + 4 + DELAY);
        }
        STATEMENTS.forEach((name, i) => assert.ok(reads[512][i] <= reads[32][i],
            `${name} reads ${reads[512][i]} at 512 revoked against ${reads[32][i]} at 32`));
    });

    it('finds the first rotation of a stake by the stake row index whatever the statistics say', async function () {
        await clear();
        await q('ANALYZE TABLE ' + MEASURE_TABLES.join(',')); // statistics of empty tables
        const last = await stackSlot(db, 32, true);
        const selects = [], doQuery = db.doQuery;
        db.doQuery = async (sql, args) => {
            if (/AS original_pubkey_id/.test(sql)) selects.push([sql, args]);
            return doQuery(sql, args);
        };
        try { await db.materializeContractDelegations(last + 3); } finally { db.doQuery = doQuery; }
        assert.strictEqual(selects.length, 2, 'one select per stake table');
        for (const [sql, args] of selects) {
            const plan = await q('EXPLAIN ' + sql, args);
            for (const alias of ['f', 'r', 'e']) assert.strictEqual(
                plan.find(row => row.table === alias).key, 'stake_row', alias + ' reads by stake_row');
        }
    });

    it('hands a revoked slot to the older delegation below the gate', async function () {
        const last = await stackSlot(db, 4, false);
        await db.deactivateContractDelegation(last + 1 + DELAY, 42, 1004, 1, VALID);
        await db.materializeContractDelegations(last + 1 + DELAY);
        assert.deepStrictEqual(await stakeKeys(), [1003, 1003]);
    });
});

describe('contract delegation slot bound writers on real MariaDB @regression @tier3', function () {
    this.timeout(600000);
    let db;
    before(async function () {
        await dbs.createDatabases(__filename);
        conn = await mariadb.createConnection({ host: dbs.DB_HOST, port: dbs.DB_PORT,
            user: dbs.DB_USER, password: dbs.DB_PASS, database: dbs.INDEXER_DB });
        await loadSchema();
        db = makeDb();
    });
    after(async function () {
        if (conn) await conn.end();
        await dbs.closeAll();
    });
    afterEach(function () { sinon.restore(); });

    it('retires the delegation after the final unstake and keeps it through a partial one', async function () {
        const last = await stackSlot(db, 2, true);
        const unstakeAt = last + 2, retireAt = unstakeAt + DELAY;
        await q(`INSERT INTO contract_stakes (action_index,source_id,version,signing_pubkey_id,
            target_contract_index,tick_id,amount,status_id,block_index,activation_block,deactivation_block)
            VALUES (900002,1,3,1002,42,1,'1',1,?,?,NULL)`, [unstakeAt, retireAt]);
        await q('UPDATE contract_stakes SET deactivation_block=? WHERE action_index=?', [retireAt, STAKE]);
        assert.strictEqual(await db.retireContractDelegationsIfUnbacked(retireAt, 42, 1, 1, VALID), 0,
            'a partial unstake residual keeps the slot backed');
        assert.deepStrictEqual(await openRows(retireAt), [2]);
        await q('UPDATE contract_stakes SET deactivation_block=? WHERE action_index=900002', [retireAt]);
        assert.strictEqual(await db.retireContractDelegationsIfUnbacked(retireAt, 42, 1, 1, VALID), 1);
        assert.deepStrictEqual(await openRows(retireAt), [], 'the final unstake retires the slot');
        await db.materializeContractDelegations(retireAt);
        assert.deepStrictEqual(await stakeKeys(), [1002, ORIGINAL_KEY],
            'the cooldown row returns to the original key once the slot retires');
    });

    it('returns the cooldown row to the original key on a revoke after the final unstake below the gate', async function () {
        const last = await stackSlot(db, 1, false);
        const unstakeAt = last + 2, revokeAt = unstakeAt + DELAY;
        await q('UPDATE contract_stakes SET deactivation_block=? WHERE action_index=?', [revokeAt, STAKE]);
        assert.strictEqual(await db.hasActiveContractDelegation(42, 1, 1001, 1, VALID, unstakeAt), true,
            'a revoke needs only the live delegation, not live stake');
        await db.deactivateContractDelegation(revokeAt, 42, 1001, 1, VALID);
        await db.materializeContractDelegations(revokeAt);
        assert.deepStrictEqual(await stakeKeys(), [1001, ORIGINAL_KEY]);
    });

    it('clears each new stamp on a reorg through the real rollback', async function () {
        const last = await stackSlot(db, 2, true);
        assert.deepStrictEqual(await openRows(last), [2]);
        await rollbackFlips.clearOrphanedDeactivations(db, last - DELAY, DELAY);
        await q('DELETE FROM contract_delegations WHERE block_index >= ?', [last - DELAY]);
        assert.deepStrictEqual(await openRows(last), [1], 'the replacement stamp is orphaned');
        const unstakeAt = last + 5;
        await q('UPDATE contract_stakes SET deactivation_block=? WHERE action_index=?', [unstakeAt + DELAY, STAKE]);
        await db.retireContractDelegationsIfUnbacked(unstakeAt + DELAY, 42, 1, 1, VALID);
        assert.deepStrictEqual(await openRows(unstakeAt + DELAY), []);
        await rollbackFlips.clearOrphanedDeactivations(db, unstakeAt + 1, DELAY);
        assert.deepStrictEqual(await openRows(unstakeAt + DELAY), [], 'a surviving stamp stays');
        await rollbackFlips.clearOrphanedDeactivations(db, unstakeAt, DELAY);
        assert.deepStrictEqual(await openRows(unstakeAt + DELAY), [1], 'the final-unstake stamp is orphaned');
    });

    it('collapses legacy slots once at a later activation height and a reorg undoes it', async function () {
        await clear();
        await q(`INSERT INTO contract_stakes (action_index,source_id,version,signing_pubkey_id,
            target_contract_index,tick_id,amount,status_id,block_index,activation_block,deactivation_block)
            VALUES (?,1,3,?,42,1,'1',1,1,1,NULL)`, [STAKE, ORIGINAL_KEY]);
        for (const [action, source, activation] of [[1, 1, 10], [2, 1, 20], [3, 7, 15]])
            await q(`INSERT INTO contract_delegations (action_index,source_id,signing_pubkey_id,
                target_contract_index,tick_id,status_id,block_index,activation_block,deactivation_block)
                VALUES (?,?,?,42,1,1,?,?,NULL)`, [action, source, 1000 + action, activation - DELAY, activation]);
        const realGet = gateRegistry.get;
        sinon.stub(gateRegistry, 'get').callsFake(key =>
            key === GATE ? Object.assign({}, realGet(key), { regtest: 50 }) : realGet(key));
        const util = new Utility(db.config);
        await util.processContractDelegationMaterializations(db.indexer.actions, db, 49);
        assert.deepStrictEqual(await openRows(49), [1, 2, 3], 'nothing changes below the height');
        await util.processContractDelegationMaterializations(db.indexer.actions, db, 50);
        assert.deepStrictEqual(await openRows(50 + DELAY), [2], 'superseded and unbacked rows retire');
        await rollbackFlips.clearOrphanedDeactivations(db, 51, DELAY);
        assert.deepStrictEqual(await openRows(50 + DELAY), [2], 'a later reorg keeps the sweep');
        await rollbackFlips.clearOrphanedDeactivations(db, 50, DELAY);
        assert.deepStrictEqual(await openRows(50 + DELAY), [1, 2, 3], 'a reorg across the height undoes it');
    });
});
