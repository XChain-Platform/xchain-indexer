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

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('../../../src/db');
const ProtocolChanges = require('../../../src/protocol_changes');
const Utility = require('../../../src/utility');
const gateRegistry = require('../../../src/consensus/gate_registry');
const { getTestConfig } = require('../../fixtures/config');
const dbs = require('../setup/db-connection');

const SQL_DIR = path.resolve(__dirname, '../../../src/sql');
const TABLES = ['index_statuses', 'contract_stakes', 'contract_unstakes',
    'contract_delegations', 'contract_delegation_rotations'];
const VALID = 1, PENDING = 2;
const CONSISTENCY = 'stake_ownership_consistency_activation.STAKE_OWNERSHIP_CONSISTENCY_ACTIVATION';

async function loadSchema(query) {
    for (const table of TABLES) {
        const sql = fs.readFileSync(path.join(SQL_DIR, table + '.sql'), 'utf8').replace(/--[^\n]*/g, '');
        for (let stmt of sql.split(';')) if ((stmt = stmt.trim())) await query(stmt);
    }
    await query("INSERT INTO index_statuses (id,status) VALUES (1,'valid'),(2,'pending')");
}

function makeDb(query) {
    const config = Object.assign({}, getTestConfig(), { NETWORK: 'regtest', COIN: 'BTC' });
    const util = new Utility(config);
    const host = { config, util, decoderDb: { getBlockTime: async () => 0 }, actions: {} };
    host.actions.protocolChanges = new ProtocolChanges(host);
    const db = Object.create(Database.prototype);
    Object.assign(db, { config, util, indexer: host, readCount: 0, readSql: [] });
    db.getStatusId = async name => name === 'valid' ? VALID : name === 'pending' ? PENDING : null;
    db.doQuery = async (sql, args) => {
        if (/^\s*SELECT/i.test(sql)) { db.readCount++; db.readSql.push(String(sql)); }
        return query(sql, args);
    };
    return db;
}

async function legacyMaterialize(db, block, rotateInWindow) {
    const applied = [], valid = await db.getStatusId('valid');
    const rejectHeld = await db.indexer.actions.protocolChanges
        .isEnabled('STAKE_DELEGATED_SIGNING_KEY', block);
    const consistent = gateRegistry.activeAt(CONSISTENCY,
        db.config.NETWORK, db.config.COIN, block, null);
    const governing = await legacyGoverning(db, valid, block);
    const pending = await db.getStatusId('pending');
    const unstakeStatuses = pending === null ? [valid] : [valid, pending];
    await legacyRotate(db, governing, valid, unstakeStatuses, block,
        rotateInWindow, applied, rejectHeld, consistent);
    await legacyRevert(db, governing, valid, unstakeStatuses, block,
        rotateInWindow, applied, rejectHeld, consistent);
    return applied;
}

async function legacyGoverning(db, valid, block) {
    return db.doQuery(`SELECT d.action_index, d.source_id, d.signing_pubkey_id,
        d.target_contract_index, d.tick_id FROM contract_delegations d
        WHERE d.status_id=? AND d.tick_id IS NOT NULL AND d.activation_block <= ?
          AND (d.deactivation_block IS NULL OR d.deactivation_block > ?)
          AND NOT EXISTS (SELECT 1 FROM contract_delegations d2
            WHERE d2.target_contract_index=d.target_contract_index AND d2.source_id=d.source_id
              AND d2.tick_id=d.tick_id AND d2.status_id=? AND d2.activation_block <= ?
              AND (d2.deactivation_block IS NULL OR d2.deactivation_block > ?)
              AND (d2.activation_block>d.activation_block OR
                (d2.activation_block=d.activation_block AND d2.action_index>d.action_index)))
        ORDER BY d.activation_block ASC, d.action_index ASC`,
    [valid, block, block, valid, block, block]);
}

async function legacyRotate(db, governing, valid, unstakeStatuses, block,
    inWindow, applied, rejectHeld, consistent) {
    const places = unstakeStatuses.map(() => '?').join(',');
    const stakeWindow = inWindow
        ? 'AND (deactivation_block IS NULL OR deactivation_block > ?)'
        : 'AND deactivation_block IS NULL';
    for (const d of governing) {
        if (rejectHeld && await db.contractPubkeyClaimedElsewhere(
            d.signing_pubkey_id, d, valid, block, true, consistent)) continue;
        const stakes = await db.doQuery(`SELECT action_index, signing_pubkey_id FROM contract_stakes
            WHERE target_contract_index=? AND source_id=? AND tick_id=? AND status_id=?
              ${stakeWindow} AND signing_pubkey_id<>? ORDER BY action_index ASC`,
        [Number(d.target_contract_index), d.source_id, d.tick_id, valid,
            ...(inWindow ? [block] : []), d.signing_pubkey_id]);
        for (const row of stakes) applied.push(await db.rotateContractStakeKey(
            'contract_stakes', row, d.action_index, d.signing_pubkey_id, block));
        const unstakes = await db.doQuery(`SELECT action_index, signing_pubkey_id FROM contract_unstakes
            WHERE target_contract_index=? AND source_id=? AND tick_id=?
              AND status_id IN (${places}) AND signing_pubkey_id<>? ORDER BY action_index ASC`,
        [Number(d.target_contract_index), d.source_id, d.tick_id,
            ...unstakeStatuses, d.signing_pubkey_id]);
        for (const row of unstakes) applied.push(await db.rotateContractStakeKey(
            'contract_unstakes', row, d.action_index, d.signing_pubkey_id, block));
    }
}

async function legacyRevert(db, governing, valid, statuses, block,
    inWindow, applied, merged, consistent) {
    const governed = new Set(governing.map(d => [d.target_contract_index, d.source_id, d.tick_id].join('|')));
    const stakeWindow = inWindow
        ? 'AND (t.deactivation_block IS NULL OR t.deactivation_block > ?)'
        : 'AND t.deactivation_block IS NULL';
    const specs = [{ table: 'contract_stakes', extra: stakeWindow,
        args: inWindow ? [valid, block] : [valid] },
    { table: 'contract_unstakes', extra: '', args: statuses }];
    for (const spec of specs) await legacyRevertTable(db, spec, governed, valid,
        block, applied, merged, consistent);
}

async function legacyRevertTable(db, spec, governed, valid, block, applied, merged, consistent) {
    const status = spec.table === 'contract_stakes'
        ? 't.status_id=?' : `t.status_id IN (${spec.args.map(() => '?').join(',')})`;
    const rows = await db.doQuery(`SELECT r.stake_action_index, r.delegation_action_index,
        r.prev_signing_pubkey_id AS original_pubkey_id, t.signing_pubkey_id AS current_pubkey_id,
        t.target_contract_index, t.source_id, t.tick_id FROM contract_delegation_rotations r
        JOIN ${spec.table} t ON t.action_index=r.stake_action_index
        WHERE r.target_table=? AND ${status} ${spec.extra}
          AND t.signing_pubkey_id<>r.prev_signing_pubkey_id
          AND NOT EXISTS (SELECT 1 FROM contract_delegation_rotations e
            WHERE e.stake_action_index=r.stake_action_index AND e.target_table=r.target_table
              AND (e.block_index<r.block_index OR (e.block_index=r.block_index
                AND e.delegation_action_index<r.delegation_action_index)))
        ORDER BY t.action_index ASC`, [spec.table, ...spec.args]);
    for (const row of rows) {
        if (governed.has([row.target_contract_index, row.source_id, row.tick_id].join('|'))) continue;
        if (String(row.current_pubkey_id) === String(row.original_pubkey_id)) continue;
        if (await db.contractPubkeyClaimedElsewhere(
            row.original_pubkey_id, row, valid, block, merged, consistent)) continue;
        applied.push(await db.rotateContractStakeKey(spec.table,
            { action_index: row.stake_action_index, signing_pubkey_id: row.current_pubkey_id },
            row.delegation_action_index, row.original_pubkey_id, block));
    }
}

function random(seed) {
    return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000);
}

function eventsFor(block, next, rnd, delegations) {
    const events = [], source = 1 + Math.floor(rnd() * 8), tick = 1 + Math.floor(rnd() * 4);
    if (rnd() < 0.7) events.push({ type: 'stake', action: next.value++, source, tick,
        key: 10 + Math.floor(rnd() * 10), deactivation: rnd() < 0.3 ? block + 3 : null });
    if (rnd() < 0.5) events.push({ type: 'unstake', action: next.value++, source, tick,
        key: 10 + Math.floor(rnd() * 10), status: rnd() < 0.5 ? VALID : PENDING });
    if (rnd() < 0.8) {
        const action = next.value++;
        events.push({ type: 'delegation', action, source, tick,
            key: 100 + Math.floor(rnd() * 6), activation: block + (rnd() < 0.25 ? 1 : 0) });
        delegations.push(action);
    }
    if (delegations.length && rnd() < 0.35)
        events.push({ type: 'revoke', action: delegations[Math.floor(rnd() * delegations.length)] });
    return events;
}

async function applyEvent(query, event, block) {
    if (event.type === 'stake') return query(`INSERT INTO contract_stakes
        (action_index,source_id,version,signing_pubkey_id,target_contract_index,tick_id,amount,
         status_id,block_index,activation_block,deactivation_block) VALUES (?,?,3,?,42,?,'1',1,?,?,?)`,
    [event.action, event.source, event.key, event.tick, block, block, event.deactivation]);
    if (event.type === 'unstake') return query(`INSERT INTO contract_unstakes
        (action_index,source_id,signing_pubkey_id,target_contract_index,tick_id,cooldown_end_block,
         amount,status_id,block_index) VALUES (?,?,?,42,?,?,'1',?,?)`,
    [event.action, event.source, event.key, event.tick, block + 10, event.status, block]);
    if (event.type === 'delegation') return query(`INSERT INTO contract_delegations
        (action_index,source_id,signing_pubkey_id,target_contract_index,tick_id,status_id,
         block_index,activation_block,deactivation_block) VALUES (?,?,?,42,?,1,?,?,NULL)`,
    [event.action, event.source, event.key, event.tick, block, event.activation]);
    return query('UPDATE contract_delegations SET deactivation_block=? WHERE action_index=?',
        [block, event.action]);
}

async function snapshot(query) {
    const out = {};
    for (const table of ['contract_stakes', 'contract_unstakes', 'contract_delegations'])
        out[table] = await query(`SELECT * FROM ${table} ORDER BY action_index ASC`);
    out.contract_delegation_rotations = await query(`SELECT target_table, delegation_action_index,
        stake_action_index, prev_signing_pubkey_id, new_signing_pubkey_id, block_index
        FROM contract_delegation_rotations ORDER BY block_index,delegation_action_index,stake_action_index`);
    return JSON.parse(JSON.stringify(out,
        (key, value) => typeof value === 'bigint' ? Number(value) : value));
}

describe('contract delegation materialization real-SQL differential @regression @tier3', function () {
    this.timeout(120000);
    before(async function () { await dbs.createDatabases(__filename); await dbs.resetIndexerDbB(); });
    after(async function () { await dbs.closeAll(); });

    it('matches the legacy pass across randomized blocks with every regtest gate active', async function () {
        await loadSchema(dbs.indexerQuery); await loadSchema(dbs.indexerBQuery);
        const legacyDb = makeDb(dbs.indexerQuery), setDb = makeDb(dbs.indexerBQuery);
        assert.strictEqual(await setDb.indexer.actions.protocolChanges
            .isEnabled('STAKE_DELEGATED_SIGNING_KEY', 1), true);
        const rnd = random(0x21299), next = { value: 1 }, delegations = [];
        for (let block = 1; block <= 60; block++) {
            for (const event of eventsFor(block, next, rnd, delegations)) {
                await applyEvent(dbs.indexerQuery, event, block);
                await applyEvent(dbs.indexerBQuery, event, block);
            }
            const expected = await legacyMaterialize(legacyDb, block, block % 3 !== 0);
            const actual = await setDb.materializeContractDelegations(block, undefined, block % 3 !== 0);
            assert.deepStrictEqual(actual, expected, 'applied mismatch at block ' + block);
            assert.deepStrictEqual(await snapshot(dbs.indexerBQuery), await snapshot(dbs.indexerQuery),
                'stored rows mismatch at block ' + block);
        }
    });

    it('keeps SELECT round trips fixed at two governing-set sizes under active gates', async function () {
        for (const size of [8, 64]) {
            await loadSchema(dbs.indexerBQuery);
            for (let i = 1; i <= size; i++) await applyEvent(dbs.indexerBQuery,
                { type: 'delegation', action: i, source: i, tick: 1, key: i + 100, activation: 1 }, 1);
            const db = makeDb(dbs.indexerBQuery);
            await db.materializeContractDelegations(10);
            assert.strictEqual(db.readCount, 5, 'read count at size ' + size);
            assert.ok(db.readSql[0].includes('foreign_claim_count'), 'active held-key guard is in the set read');
        }
    });
});
