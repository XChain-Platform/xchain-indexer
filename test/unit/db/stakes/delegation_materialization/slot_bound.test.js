'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC, https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available; contact
// legal@dankest.llc.

// Unit side of the contract delegation slot bound: the registry row, the gate decision in
// the DELEGATE and UNSTAKE handlers on each side of it, and the statements each writer
// issues. The real-SQL lifecycle and read-count proof lives in
// test/integration/scenarios/contract_delegation_slot_bound.test.js.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { getTestConfig } = require('../../../../fixtures/config.js');
const Utility = require('../../../../../src/utility.js');
const delegations = require('../../../../../src/db/delegations/index.js');
const delegateSettle = require('../../../../../src/actions/delegate/settle.js');
const unstakeSettle = require('../../../../../src/actions/unstake/settle.js');
const rollbackFlips = require('../../../../../src/db/rollback/in_place_flips.js');
const gateRegistry = require('../../../../../src/consensus/gate_registry.js');
const { UNARMED } = require('../../../../../src/protocol_changes/core.js');

const GATE =
    'contract_delegation_slot_bound_activation.CONTRACT_DELEGATION_SLOT_BOUND_ACTIVATION';

afterEach(function () { sinon.restore(); });

function scriptedDb(selectRows, updateResult) {
    const calls = [];
    return { calls, doQuery: async (sql, args) => {
        calls.push({ sql, args });
        return /^\s*SELECT/.test(sql) ? selectRows : updateResult;
    } };
}

function handler(network) {
    const indexerDb = {
        getAddressId: sinon.stub().resolves(5),
        getTickerId: sinon.stub().resolves(7),
        getStatusId: sinon.stub().resolves(1),
        retireSupersededContractDelegations: sinon.stub().resolves(1),
        retireContractDelegationsIfUnbacked: sinon.stub().resolves(1),
    };
    return { config: Object.assign({}, getTestConfig(), { NETWORK: network }), indexerDb };
}

const DELEGATE = { STATUS: 'valid', COIN: 'BTC', BLOCK_INDEX: 100, ACTIVATION_BLOCK: 106,
    SOURCE: 'src', TICK: 'TKN', TARGET_CONTRACT_INDEX: '42', ACTION_INDEX: 900 };

describe('contract delegation slot bound registry row @regression @tier1', function () {
    it('uses the v1.0.13 public heights and is active from zero on regtest', function () {
        const row = gateRegistry.get(GATE);
        assert.strictEqual(row.mainnet, UNARMED);
        assert.strictEqual(row.testnet, UNARMED);
        assert.strictEqual(row['BTC:mainnet'], 982200);
        assert.strictEqual(row['LTC:mainnet'], 3238700);
        assert.strictEqual(row['DOGE:mainnet'], 6519700);
        assert.strictEqual(row['BTC:testnet'], 168720);
        assert.strictEqual(row['LTC:testnet'], 5175540);
        assert.strictEqual(row['DOGE:testnet'], 68215100);
        assert.strictEqual(row.regtest, 0);
    });
});

describe('contract delegation slot bound handler gate @regression @tier1', function () {
    it('caps the prior delegation from a valid DELEGATE v1 at or above the gate', async function () {
        const ctx = handler('regtest');
        await delegateSettle.retirePreviousContractDelegation.call(ctx, Object.assign({}, DELEGATE));
        sinon.assert.calledOnceWithExactly(ctx.indexerDb.retireSupersededContractDelegations,
            106, 42, 5, 7, 1, 900);
    });

    it('leaves prior delegations open below the gate and for an invalid DELEGATE v1', async function () {
        const below = handler('testnet');
        await delegateSettle.retirePreviousContractDelegation.call(below, Object.assign({}, DELEGATE));
        const invalid = handler('regtest');
        await delegateSettle.retirePreviousContractDelegation.call(invalid,
            Object.assign({}, DELEGATE, { STATUS: 'invalid: no stake' }));
        sinon.assert.notCalled(below.indexerDb.retireSupersededContractDelegations);
        sinon.assert.notCalled(invalid.indexerDb.retireSupersededContractDelegations);
    });

    it('retires an unbacked slot from UNSTAKE at the gate and never below it', async function () {
        const at = handler('regtest');
        const below = handler('testnet');
        const data = { COIN: 'BTC', BLOCK_INDEX: 100, TICK: 'TKN', TARGET_CONTRACT_INDEX: '42' };
        await unstakeSettle.retireUnbackedContractDelegation.call(at, data, 5, 6);
        await unstakeSettle.retireUnbackedContractDelegation.call(below, data, 5, 6);
        sinon.assert.calledOnceWithExactly(at.indexerDb.retireContractDelegationsIfUnbacked,
            106, 42, 5, 7, 1);
        sinon.assert.notCalled(below.indexerDb.retireContractDelegationsIfUnbacked);
    });
});

describe('contract delegation slot lifecycle writes @regression @tier1', function () {
    it('reads one newest earlier row and caps it only while it is still open', async function () {
        const open = scriptedDb([{ action_index: 899, deactivation_block: null }], { affectedRows: 1 });
        assert.strictEqual(await delegations.retireSupersededContractDelegations.call(
            open, 106, 42, 5, 7, 1, 900), 1);
        assert.match(open.calls[0].sql, /ORDER BY activation_block DESC, action_index DESC LIMIT 1/);
        assert.deepStrictEqual(open.calls[0].args, [42, 5, 7, 1, 106, 106, 900]);
        assert.deepStrictEqual(open.calls[1].args, [106, 899]);
        const capped = scriptedDb([{ action_index: 899, deactivation_block: 106 }], { affectedRows: 1 });
        assert.strictEqual(await delegations.retireSupersededContractDelegations.call(
            capped, 106, 42, 5, 7, 1, 900), 0);
        assert.strictEqual(capped.calls.length, 1, 'an already-capped row is not rewritten');
    });

    it('retires the newest open row only when no undeactivated stake remains', async function () {
        const open = scriptedDb([{ action_index: 899, deactivation_block: null }], { affectedRows: 1 });
        assert.strictEqual(await delegations.retireContractDelegationsIfUnbacked.call(
            open, 106, 42, 5, 7, 1), 1);
        assert.match(open.calls[1].sql, /NOT EXISTS[\s\S]*s\.deactivation_block IS NULL/);
        assert.deepStrictEqual(open.calls[1].args, [106, 899, 1]);
        const none = scriptedDb([], { affectedRows: 1 });
        assert.strictEqual(await delegations.retireContractDelegationsIfUnbacked.call(
            none, 106, 42, 5, 7, 1), 0);
        assert.strictEqual(none.calls.length, 1);
    });

    it('sweeps unbacked slots and chains legacy rows at the retirement floor', async function () {
        const db = scriptedDb([], { affectedRows: 2 });
        assert.strictEqual(await delegations.collapseContractDelegationSlots.call(db, 1, 100, 106), 4);
        assert.match(db.calls[0].sql, /NOT EXISTS/);
        assert.deepStrictEqual(db.calls[0].args, [106, 1, 1]);
        assert.match(db.calls[1].sql, /LEAD\(activation_block\)/);
        assert.match(db.calls[1].sql, /GREATEST\(\?, next_activation_block\)/);
        assert.deepStrictEqual(db.calls[1].args, [106, 1, 100]);
    });

    it('rollback clears replacement and final-unstake stamps at the shared delay boundary', async function () {
        const calls = [];
        const db = { doQuery: async (sql, args) => { calls.push({ sql, args }); return []; } };

        await rollbackFlips.clearOrphanedDeactivations(db, 100, 6);

        const reset = calls.find(call => /UPDATE contract_delegations\s+SET/.test(call.sql));
        assert.ok(reset);
        assert.match(reset.sql, /deactivation_block >= \?/);
        assert.deepStrictEqual(reset.args, [106]);
    });
});

describe('contract delegation slot-bound activation sweep @regression @tier1', function () {
    it('runs once at the regtest gate before materialization', async function () {
        const util = new Utility(getTestConfig());
        const calls = [];
        const db = {
            getStatusId: sinon.stub().resolves(1),
            collapseContractDelegationSlots: sinon.stub().callsFake(async () => { calls.push('collapse'); }),
            materializeContractDelegations: sinon.stub().callsFake(async () => { calls.push('materialize'); return []; }),
        };
        const actions = { protocolChanges: { isEnabled: sinon.stub().resolves(true) } };

        await util.processContractDelegationMaterializations(actions, db, 0);
        await util.processContractDelegationMaterializations(actions, db, 1);

        sinon.assert.calledOnceWithExactly(db.collapseContractDelegationSlots, 1, 0, 6);
        assert.deepStrictEqual(calls, ['collapse', 'materialize', 'materialize']);
    });
});
