// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

const assert = require('assert');
const sinon = require('sinon');

const observability = require('../../../../src/observability/index.js');
const airdropMethods = require('../../../../src/actions/airdrop/settle.js');
const dispenserMethods = require('../../../../src/actions/dispenser/settle.js');

const HOSTILE_TICK = 'TICK\nFORGED\x1b'.padEnd(70000, 'X');

function handlerUtil(){
    return {
        addAddressTicker: sinon.stub(),
        bcgt: sinon.stub().returns(false),
        logAmount: value => String(value),
    };
}

describe('action log wire fields @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('bounds and escapes hostile fields in representative handler status lines', async function(){
        const info = sinon.stub(observability.getLogger(), 'info');
        await airdropMethods.settleAirdropLeg.call({
            util: handlerUtil(),
            indexerDb: { createAirdrop: sinon.stub().resolves() },
        }, { TICK: HOSTILE_TICK, AMOUNT: '1' }, { SOURCE: 'source' }, {
            credits: [], debits: [], fees: { AMOUNT: 0 }, gasTick: 'GAS',
        }, 'invalid', new Set(), 0);

        await dispenserMethods.recordDispenserAction.call({
            util: handlerUtil(),
            config: { COIN: 'BTC' },
            indexerDb: { createDispenser: sinon.stub().resolves() },
        }, {
            data: { GIVE_AMOUNT: '1', GET_AMOUNT: '2', GIVE_TICK: HOSTILE_TICK,
                GET_COIN: 'BTC', GET_TICK: HOSTILE_TICK, SOURCE: 'source', GET_ADDRESS: 'target' },
            error: 'invalid', format: 0, dispenserInfo: null, dispenser: {},
        });

        assert.strictEqual(info.callCount, 2);
        for(const call of info.getCalls()){
            const line = String(call.args[0]);
            assert.ok(line.length < 600, 'bounded line length: ' + line.length);
            assert.ok(!/[\r\n]/.test(line), 'line contains no raw CR or LF');
            assert.ok(line.includes('\\n'), 'line exposes the escaped newline');
        }
    });
});
