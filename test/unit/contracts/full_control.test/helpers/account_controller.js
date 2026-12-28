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
// Binds contract 9 to the paying account of one route from outflow_routes.js and
// reads back what the handler asked it and what it billed.

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const GATE       = 'ADDRESS_CONTROLLER_FULL_CONTROL';
const CONTROLLER = 9;
// 1000 metered gas at 0.00001 GAS each.
const GAS_BILLED = 1000;
const GUARD_FEE  = '0.01';

const ALLOW  = { allow: true, reason: null, gasBilled: GAS_BILLED };
const REFUSE = { allow: false, reason: 'source refused', gasBilled: 0 };

// `verdict` is a guard result, or a function of the 0-based run number returning one.
function bindAccountController(ctx, { active = true, verdict = ALLOW } = {}){
    let runs = [];
    let other = ctx.actions.protocolChanges.isEnabled;
    ctx.actions.protocolChanges.isEnabled = sinon.stub().callsFake(
        async (name, ...rest) => name === GATE ? active : other(name, ...rest));
    ctx.db.config = Object.assign({}, ctx.actions.config, {
        GAS: 'XCHAIN', GAS_PRICE: '0.00001',
        GAS_SCHEDULE: Object.assign({}, ctx.actions.config['GAS_SCHEDULE'], { VM_GUARD_GAS_CEILING: 200000 })
    });
    ctx.db.getEffectiveAddressControllerForGuard = sinon.stub().resolves({ contract_index: CONTROLLER });
    ctx.actions.actionExecute = Object.assign({}, ctx.actions.actionExecute, {
        runControllerGuard: sinon.stub().callsFake(async request => {
            runs.push(request);
            return typeof verdict === 'function' ? verdict(runs.length - 1) : verdict;
        })
    });
    ctx.runs = runs;
    return ctx;
}

async function runRoute(ctx){
    await ctx.handler.parse(ctx.params, ctx.data, null);
    return ctx;
}

// [tick, amount, address] of every debit the handler wrote.
function debits(ctx){
    return ctx.db.createDebit.getCalls().map(call => [call.args[1], String(call.args[2]), call.args[3]]);
}

function guardFeeDebits(ctx, payer){
    return debits(ctx).filter(([tick, , address]) => tick === 'XCHAIN' && address === payer);
}

// [actionType, actionClass] per run: the type the guard saw and the class its binding was read by.
function guardRuns(ctx){
    let classes = ctx.db.getEffectiveAddressControllerForGuard.getCalls().map(call => call.args[1]);
    assert.strictEqual(classes.length, ctx.runs.length, 'one binding read per guard run');
    return ctx.runs.map((request, index) => [request.actionType, classes[index]]);
}

module.exports = {
    GATE, CONTROLLER, GUARD_FEE, ALLOW, REFUSE,
    bindAccountController, runRoute, debits, guardFeeDebits, guardRuns
};
