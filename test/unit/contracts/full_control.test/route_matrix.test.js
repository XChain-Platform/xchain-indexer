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
// Every outflow route over its real handler, on both sides of the account
// controller's full-control gate.

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const { ROUTES, SOURCE, DEST } = require('./helpers/outflow_routes.js');
const { NEVER, withXchainFeeHeight } = require('../../../helpers/xchain_fee_height.js');
const { REFUSE, bindAccountController, runRoute, debits, guardFeeDebits, guardRuns } = require('./helpers/account_controller.js');

async function run(route, options){
    let ctx = bindAccountController(route.build(), options);
    await runRoute(ctx);
    let own = {
        status: ctx.data['STATUS'], ctx, debits: debits(ctx),
        gasPaid: guardFeeDebits(ctx, route.payer || SOURCE).reduce((sum, row) => ctx.util.bcadd(sum, row[1], 8), '0'),
        gasArrived: ctx.db.createCredit.getCalls().filter(call => call.args[1] === 'XCHAIN' && call.args[3] === DEST)
            .reduce((sum, call) => ctx.util.bcadd(sum, String(call.args[2]), 8), '0')
    };
    sinon.restore();
    return own;
}

describe('account controller over every outflow route', function () {
    afterEach(() => sinon.restore());

    for(const route of ROUTES){
        it(route.name + ' is refused by the paying account controller from the gate', async function () {
            let result = await run(route, { verdict: REFUSE });
            assert.strictEqual(result.status, 'invalid: source refused');
            assert.deepStrictEqual(guardRuns(result.ctx), route.runs.slice(0, 1));
            assert.strictEqual(result.ctx.runs[0].from, route.payer || SOURCE);
            assert.strictEqual(result.ctx.runs[0].hostData['SOURCE'], route.payer || SOURCE, 'the paying account is the guard caller');
            sinon.assert.calledWith(result.ctx.db.getAddressId, route.payer || SOURCE);
            assert.deepStrictEqual(result.debits, [], 'a refused move writes no debit');
            sinon.assert.notCalled(result.ctx.db.createEscrow);
        });

        it(route.name + ' settles and bills the paying account when its controller allows', async function () {
            let before = await run(route, { active: false });
            let result = await run(route);
            assert.strictEqual(result.status, 'valid');
            assert.deepStrictEqual(guardRuns(result.ctx), route.runs);
            let owed = result.ctx.util.bcmul('0.01', route.runs.length, 8);
            let charged = route.sweepsGas
                ? result.ctx.util.bcsub(before.gasArrived, result.gasArrived, 8)
                : result.ctx.util.bcsub(result.gasPaid, before.gasPaid, 8);
            assert.strictEqual(Number(charged), Number(owed));
        });

        it(route.name + ' never consults the binding below the gate', async function () {
            // From the fee height a route off BTC also asks whether XCHAIN exists, so count reads below it
            let result = await withXchainFeeHeight(NEVER, () => run(route, { active: false, verdict: REFUSE }));
            assert.strictEqual(result.status, 'valid');
            assert.strictEqual(result.ctx.runs.length, 0);
            sinon.assert.notCalled(result.ctx.db.getEffectiveAddressControllerForGuard);
            // Reading the GAS row can intern a ticker id, so an extra read would alter replayed state.
            let gasReads = result.ctx.db.getTokenInfo.getCalls().filter(call => call.args[0] === 'XCHAIN').length;
            assert.strictEqual(gasReads, route.gasReads, 'GAS token reads');
        });
    }
});
