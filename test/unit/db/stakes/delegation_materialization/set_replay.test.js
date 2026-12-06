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
const rotation = require('../../../../../src/db/contracts/delegation_rotation');
const ProtocolChanges = require('../../../../../src/protocol_changes');

const VALID = 1;
const PENDING = 2;

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function slot(row) {
    return [row.target_contract_index, row.source_id, row.tick_id].join('|');
}

function activeDelegations(state, block) {
    let active = state.delegations.filter(d => d.status_id === VALID && d.tick_id !== null &&
        d.activation_block <= block && (d.deactivation_block === null || d.deactivation_block > block));
    let latest = new Map();
    for (const row of active) {
        let prior = latest.get(slot(row));
        if (!prior || row.activation_block > prior.activation_block ||
            (row.activation_block === prior.activation_block && row.action_index > prior.action_index))
            latest.set(slot(row), row);
    }
    return Array.from(latest.values()).sort((a, b) =>
        a.activation_block - b.activation_block || a.action_index - b.action_index);
}

function pendingRows(state, table, governing, block, inWindow) {
    let rows = state[table];
    let statuses = table === 'stakes' ? [VALID] : [VALID, PENDING];
    let out = [];
    for (const d of governing) for (const row of rows) {
        if (slot(row) !== slot(d) || !statuses.includes(row.status_id)) continue;
        if (table === 'stakes' && !(row.deactivation_block === null ||
            (inWindow && row.deactivation_block > block))) continue;
        if (row.signing_pubkey_id === d.signing_pubkey_id) continue;
        out.push({ delegation_action_index: d.action_index,
            action_index: row.action_index, signing_pubkey_id: row.signing_pubkey_id });
    }
    return out.sort((a, b) => a.delegation_action_index - b.delegation_action_index ||
        a.action_index - b.action_index);
}

function claimed(state, pubkey, row, block, consistent) {
    let foreignStake = state.stakes.some(s => s.status_id === VALID &&
        s.signing_pubkey_id === pubkey && slot(s) !== slot(row) &&
        (consistent || s.deactivation_block === null));
    let foreignDelegation = state.delegations.some(d => d.status_id === VALID &&
        d.signing_pubkey_id === pubkey && slot(d) !== slot(row) &&
        (d.deactivation_block === null || d.deactivation_block > block));
    return foreignStake || foreignDelegation;
}

function claimedFallback(state, pubkey, row) {
    let foreignStake = state.stakes.some(s => s.status_id === VALID &&
        s.signing_pubkey_id === pubkey && slot(s) !== slot(row));
    let anyDelegation = state.delegations.some(d => d.status_id === VALID &&
        d.signing_pubkey_id === pubkey && d.deactivation_block === null);
    return foreignStake || anyDelegation;
}

function revertRows(state, table, governing, block, inWindow, sqlExcluded) {
    let rows = state[table];
    let governed = new Set(governing.map(slot));
    let out = [];
    for (const row of rows) {
        if (table === 'stakes' && (row.status_id !== VALID || !(row.deactivation_block === null ||
            (inWindow && row.deactivation_block > block)))) continue;
        if (table === 'unstakes' && ![VALID, PENDING].includes(row.status_id)) continue;
        if (sqlExcluded && governed.has(slot(row))) continue;
        let history = state.rotations.filter(r => r.target_table === 'contract_' + table &&
            r.stake_action_index === row.action_index).sort((a, b) =>
            a.block_index - b.block_index || a.delegation_action_index - b.delegation_action_index);
        if (!history.length || row.signing_pubkey_id === history[0].prev_signing_pubkey_id) continue;
        out.push({ stake_action_index: row.action_index,
            delegation_action_index: history[0].delegation_action_index,
            original_pubkey_id: history[0].prev_signing_pubkey_id,
            current_pubkey_id: row.signing_pubkey_id,
            target_contract_index: row.target_contract_index,
            source_id: row.source_id, tick_id: row.tick_id });
    }
    return out.sort((a, b) => a.stake_action_index - b.stake_action_index);
}

function rotate(state, table, row, delegation, pubkey, block) {
    let name = table.replace('contract_', '');
    let target = state[name].find(r => r.action_index === row.action_index);
    let applied = { target_table: table, stake_action_index: row.action_index,
        delegation_action_index: delegation, prev_signing_pubkey_id: row.signing_pubkey_id,
        new_signing_pubkey_id: pubkey, block_index: block };
    target.signing_pubkey_id = pubkey;
    state.rotations.push(clone(applied));
    return applied;
}

function makeDb(state) {
    let db = Object.assign({}, rotation, { state, config: { NETWORK: 'regtest', COIN: 'BTC' } });
    db.getStatusId = async name => name === 'valid' ? VALID : name === 'pending' ? PENDING : null;
    db.rotateContractStakeKey = async (table, row, delegation, pubkey, block) =>
        rotate(state, table, row, delegation, pubkey, block);
    db.doQuery = async (sql, args) => routeQuery(db, sql, args);
    db.queryCount = 0;
    let gateHost = { config: db.config, util: {}, decoderDb: { getBlockTime: async () => 0 } };
    db.indexer = { actions: { protocolChanges: new ProtocolChanges(gateHost) } };
    return db;
}

function routeQuery(db, sql, args) {
    assert.strictEqual((String(sql).match(/\?/g) || []).length, (args || []).length,
        'placeholder count for ' + String(sql).trim().split(/\s+/).slice(0, 4).join(' '));
    db.queryCount++;
    let state = db.state, block = db.block;
    let governing = activeDelegations(state, block);
    if (/FROM contract_delegation_rotations r/.test(sql)) {
        let table = args.includes('contract_stakes') ? 'stakes' : 'unstakes';
        return revertRows(state, table, governing, block, db.inWindow, true).map(row =>
            Object.assign({ foreign_claim_count: (db.rejectHeld
                ? claimed(state, row.original_pubkey_id, row, block, db.consistent)
                : claimedFallback(state, row.original_pubkey_id, row)) ? 1 : 0 }, row));
    }
    if (/JOIN contract_stakes t\b/.test(sql))
        return pendingRows(state, 'stakes', governing, block, db.inWindow);
    if (/JOIN contract_unstakes t\b/.test(sql))
        return pendingRows(state, 'unstakes', governing, block, db.inWindow);
    if (/FROM contract_delegations d\b/.test(sql)) return governing.map(d => Object.assign({
        foreign_claim_count: claimed(state, d.signing_pubkey_id, d, block, db.consistent) ? 1 : 0
    }, d));
    if (/SELECT 1 FROM \(/.test(sql)) {
        let row = { target_contract_index: args[5], source_id: args[6], tick_id: args[7] };
        return claimed(state, args[0], row, block, db.consistent) ? [{ 1: 1 }] : [];
    }
    if (/FROM contract_stakes\s+WHERE signing_pubkey_id=\?/.test(sql)) {
        let row = { target_contract_index: args[2], source_id: args[3], tick_id: args[4] };
        return state.stakes.some(s => s.status_id === VALID && s.signing_pubkey_id === args[0] &&
            slot(s) !== slot(row)) ? [{ 1: 1 }] : [];
    }
    if (/FROM contract_delegations\s+WHERE signing_pubkey_id=\?/.test(sql))
        return state.delegations.some(d => d.status_id === VALID &&
            d.signing_pubkey_id === args[0] && d.deactivation_block === null) ? [{ 1: 1 }] : [];
    return [];
}

async function legacyPass(state, block, rejectHeld, inWindow, consistent) {
    let applied = [], governing = activeDelegations(state, block);
    for (const d of governing) {
        if (rejectHeld && claimed(state, d.signing_pubkey_id, d, block, consistent)) continue;
        for (const table of ['stakes', 'unstakes']) {
            let rows = pendingRows(state, table, [d], block, inWindow);
            for (const row of rows) applied.push(rotate(state, 'contract_' + table,
                row, d.action_index, d.signing_pubkey_id, block));
        }
    }
    let governed = new Set(governing.map(slot));
    for (const table of ['stakes', 'unstakes']) for (const row of
        revertRows(state, table, governing, block, inWindow, false)) {
        if (governed.has(slot(row))) continue;
        let isClaimed = rejectHeld
            ? claimed(state, row.original_pubkey_id, row, block, consistent)
            : claimedFallback(state, row.original_pubkey_id, row);
        if (isClaimed) continue;
        applied.push(rotate(state, 'contract_' + table,
            { action_index: row.stake_action_index, signing_pubkey_id: row.current_pubkey_id },
            row.delegation_action_index, row.original_pubkey_id, block));
    }
    return applied;
}

function random(seed) {
    return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000);
}

function addEvents(state, block, rnd) {
    let source = 1 + Math.floor(rnd() * 6), tick = 1 + Math.floor(rnd() * 3);
    if (rnd() < 0.65) state.stakes.push({ action_index: state.next++, target_contract_index: 42,
        source_id: source, tick_id: tick, signing_pubkey_id: 10 + Math.floor(rnd() * 8),
        status_id: VALID, deactivation_block: rnd() < 0.3 ? block + 2 : null });
    if (rnd() < 0.45) state.unstakes.push({ action_index: state.next++, target_contract_index: 42,
        source_id: source, tick_id: tick, signing_pubkey_id: 10 + Math.floor(rnd() * 8),
        status_id: rnd() < 0.5 ? VALID : PENDING });
    if (rnd() < 0.75) state.delegations.push({ action_index: state.next++, target_contract_index: 42,
        source_id: source, tick_id: tick, signing_pubkey_id: 100 + Math.floor(rnd() * 5),
        status_id: VALID, activation_block: block + (rnd() < 0.25 ? 1 : 0), deactivation_block: null });
    if (state.delegations.length && rnd() < 0.3)
        state.delegations[Math.floor(rnd() * state.delegations.length)].deactivation_block = block;
}

describe('delegation materialization set-query differential replay @regression @tier1', function () {
    it('matches legacy rows and applied order across randomized blocks and gate states', async function () {
        let left = { next: 1, stakes: [], unstakes: [], delegations: [], rotations: [] };
        let right = clone(left), rnd = random(0x5eed1234);
        for (let block = 1; block <= 80; block++) {
            addEvents(left, block, rnd);
            right = clone(left);
            let rejectHeld = block % 3 !== 0, inWindow = block % 4 >= 2, consistent = block % 5 >= 3;
            let expected = await legacyPass(left, block, rejectHeld, inWindow, consistent);
            let db = makeDb(right);
            Object.assign(db, { block, inWindow, consistent, rejectHeld });
            let actual = await db.materializeContractDelegations(block, rejectHeld, inWindow, consistent);
            assert.deepStrictEqual(actual, expected, 'applied mismatch at block ' + block);
            assert.deepStrictEqual(right, left, 'stored row mismatch at block ' + block);
        }
    });

    it('keeps production reads bounded at two governing-set sizes with active gates', async function () {
        for (const size of [8, 64]) {
            let state = { next: 1000, stakes: [], unstakes: [], delegations: [], rotations: [] };
            for (let i = 1; i <= size; i++) {
                state.delegations.push({ action_index: i, target_contract_index: 42, source_id: i,
                    tick_id: 1, signing_pubkey_id: i + 100, status_id: VALID,
                    activation_block: 1, deactivation_block: null });
            }
            let db = makeDb(state);
            Object.assign(db, { block: 10, inWindow: false, consistent: true });
            await db.materializeContractDelegations(10, undefined, false, undefined);
            assert.strictEqual(db.queryCount, 5,
                'governing, two set reads, and two revert reads at size ' + size);
        }
    });
});
