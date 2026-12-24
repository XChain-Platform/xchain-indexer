// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
//
// An outflow wrapped in a BATCH or emitted by a contract reaches the same handler as a
// top-level action, so the account controller answers for it too. The gate itself is read
// here through the real activation table, not a stub.

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const { buildDestroy } = require('./helpers/outflow_routes.js');
const { GATE, REFUSE, bindAccountController, debits, guardRuns } = require('./helpers/account_controller.js');
const Actions = require('../../../../src/actions/index.js');
const Batch   = require('../../../../src/actions/batch/index.js');
const Execute = require('../../../../src/actions/execute/index.js');
const ProtocolChanges = require('../../../../src/protocol_changes.js');
const { util } = require('../controller_enforcement.test/helpers/controller_fixture');

const CONTRACT_INDEX = 77;

// The real BATCH parser over the real dispatch table, with the real DESTROY handler behind it.
async function runBatch(options){
    let ctx = bindAccountController(buildDestroy(), options);
    let loader = Object.assign({}, ctx.actions, {
        actionAliases: {}, _actionCounters: {}, _primaryVerdict: null,
        isBatchProbeForbiddenSubAction: Actions.isBatchProbeForbiddenSubAction,
        assignActionAddressIds: async () => {},
        actionDestroy: ctx.handler,
        processAction: Actions.prototype.processAction
    });
    ctx.db.isActionAllowed.resolves(true);
    // BATCH restores its own STATUS onto the shared record, so each leg's is read as it is written.
    let legs = [];
    ctx.db.createDestroy = sinon.stub().callsFake(async row => { legs.push(row['STATUS']); });
    let data = Object.assign({}, ctx.data, {
        ACTION: 'BATCH', TX_DATA: 'BATCH|0|DESTROY|0|TEST|10|one;DESTROY|0|OTHER|20|two'
    });
    await new Batch(loader).parse(['0'], data, null);
    assert.strictEqual(data['STATUS'], 'valid', 'the BATCH itself is well formed');
    return { ctx, legs };
}

async function runEmission(options){
    let ctx = bindAccountController(buildDestroy(), options);
    let execute = new Execute(Object.assign({}, ctx.actions, { actionDestroy: ctx.handler }));
    ctx.db.getContractPermissions = sinon.stub().resolves(null);
    let error = null;
    try {
        await execute.processEmission({ action: 'DESTROY', params: { tick: 'TEST', quantity: '10', memo: '' } },
            Object.assign({}, ctx.data, { ACTION: 'EXECUTE', CONTRACT_ACTION_INDEX: CONTRACT_INDEX }), 0);
    } catch(e) {
        error = e.message;
    }
    return { ctx, error };
}

describe('account controller over wrapped and emitted outflows', function () {
    afterEach(() => sinon.restore());

    it('refuses every BATCH leg that gives up a balance', async function () {
        let { ctx, legs } = await runBatch({ verdict: REFUSE });
        assert.deepStrictEqual(legs, ['invalid: source refused', 'invalid: source refused']);
        assert.deepStrictEqual(guardRuns(ctx), [['DESTROY', 'burn'], ['DESTROY', 'burn']]);
        assert.deepStrictEqual(debits(ctx), []);
    });

    it('settles BATCH legs without asking below the gate', async function () {
        let { ctx, legs } = await runBatch({ active: false, verdict: REFUSE });
        assert.deepStrictEqual(legs, ['valid', 'valid']);
        assert.strictEqual(ctx.runs.length, 0);
        assert.deepStrictEqual(debits(ctx).filter(([tick]) => tick !== 'XCHAIN').map(row => row[1]), ['10', '20']);
    });

    it('runs the same guard, keyed to the contract account, for an outflow a contract emits', async function () {
        let { ctx, error } = await runEmission({ verdict: REFUSE });
        assert.strictEqual(error, 'DESTROY: invalid: source refused');
        assert.deepStrictEqual(guardRuns(ctx), [['DESTROY', 'burn']]);
        assert.match(ctx.runs[0].from, new RegExp('^C:.+:' + CONTRACT_INDEX + '$'), 'the contract is the paying account');
        assert.deepStrictEqual(debits(ctx), []);
    });

    it('settles an emitted outflow without asking below the gate', async function () {
        let { ctx, error } = await runEmission({ active: false, verdict: REFUSE });
        assert.strictEqual(error, null);
        assert.strictEqual(ctx.runs.length, 0);
        assert.strictEqual(debits(ctx).length, 1);
    });
});

describe('account full-control gate through the activation table', function () {
    async function activeAt(network, time){
        let protocolChanges = new ProtocolChanges({
            config: { NETWORK: network }, util: {}, decoderDb: { getBlockTime: async () => time }
        });
        return util.isFullControlActive({ protocolChanges }, { BLOCK_INDEX: 1 });
    }

    it('is boundary-exact at the v1.0.13 instants and on from regtest genesis', async function () {
        for(const [network, instant] of Object.entries({ mainnet: 1798588800, testnet: 1798372800 })){
            assert.strictEqual(await activeAt(network, 1), false, network + ' at genesis');
            assert.strictEqual(await activeAt(network, instant - 1), false, network + ' below');
            assert.strictEqual(await activeAt(network, instant), true, network + ' at');
        }
        assert.strictEqual(await activeAt('regtest', 0), true);
        assert.ok(ProtocolChanges.get('protocol_changes.changes.' + GATE), 'the gate has a registry row');
    });
});
