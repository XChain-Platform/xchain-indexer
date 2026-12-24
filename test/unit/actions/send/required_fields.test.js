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
// SEND legs whose wire group stops short of a DESTINATION (absent) or ends in a trailing pipe
// (empty). A wire leg of the empty shape is refused at every height; an emitted one, the absent
// shape and the other missing fields are refused from the required-fields gate.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const { getLogger } = require('../../../../src/observability/index.js');
const gateRegistry = require('../../../../src/consensus/gate_registry');
const { stubGate } = require('../../../helpers/gate_modules.js');
const { makeLedgerWorld } = require('./helpers/ledger_world.js');

const GATE = 'send_required_fields_activation.SEND_REQUIRED_FIELDS_ACTIVATION';
const REFUSED = 'invalid: DESTINATION (required)';

// Legacy wire carries no VERSION; the intake injects VERSION 0 the way normalizeTransactionAction does.
function legacy(world, params){
    assert.strictEqual(world.util.isLegacyActionFormat(params), true);
    params = params.slice();
    params.splice(0, 0, 0);
    return { params, format: world.util.getFormatVersion(params[0]) };
}

// Each wire shape: its params (B is a well-formed destination), its FORMAT, and the per-leg
// statuses once refused. `legacy` shapes go through the VERSION injection first.
const SHAPES = [
    { name: 'FORMAT 0, absent',  params: ['0', 'FOO', '1'], format: 0, legs: [REFUSED], absent: true },
    { name: 'FORMAT 0, empty',   params: ['0', 'FOO', '1', ''], format: 0, legs: [REFUSED] },
    { name: 'FORMAT 1, empty',   params: ['1', 'FOO', '2', 'B', '1', ''], format: 1, legs: ['valid', REFUSED] },
    { name: 'FORMAT 2, absent',  params: ['2', 'FOO', '2', 'B', 'FOO', '1'], format: 2, legs: ['valid', REFUSED], absent: true },
    { name: 'FORMAT 2, empty',   params: ['2', 'FOO', '2', 'B', 'FOO', '1', ''], format: 2, legs: ['valid', REFUSED] },
    { name: 'FORMAT 3, absent',  params: ['3', 'FOO', '2', 'B', 'm', 'FOO', '1'], format: 3, legs: ['valid', REFUSED], absent: true },
    { name: 'FORMAT 3, empty',   params: ['3', 'FOO', '2', 'B', 'm', 'FOO', '1', ''], format: 3, legs: ['valid', REFUSED] },
    { name: 'legacy, absent',    params: ['FOO', '1'], legacy: true, legs: [REFUSED], absent: true },
    { name: 'legacy, empty',     params: ['FOO', '1', ''], legacy: true, legs: [REFUSED] },
];

async function runShape(world, shape){
    let params = shape.params.map((p) => (p === 'B' ? world.addr(1) : p));
    let format = shape.format;
    if(shape.legacy) ({ params, format } = legacy(world, params));
    return world.runSend(params, format);
}

// The refused leg wrote nothing: no credit row, no new address row, SOURCE debited only for
// the legs that settled, and the block closes cleanly.
async function assertNothingWritten(world, valid){
    assert.deepStrictEqual(world.credits().filter((c) => c.address === null), [], 'no credit row for the refused leg');
    assert.ok(!world.interned().includes('undefined'), 'no address row for the refused leg');
    assert.deepStrictEqual(world.credits().map((c) => c.address), valid ? [world.addr(1)] : []);
    assert.strictEqual(world.balanceOf(world.SOURCE), valid ? '98' : '100');
    assert.strictEqual(await world.closeBlock(), null, 'the block closes cleanly');
}

describe('SEND legs with a missing DESTINATION @regression @tier1', function () {
    beforeEach(function () { sinon.stub(getLogger(), 'info'); });
    afterEach(function () { sinon.restore(); });

    it('arms at the v1.0.13 public heights and at regtest genesis', function () {
        const heights = {
            mainnet: { BTC: 982200, LTC: 3238700, DOGE: 6519700 },
            testnet: { BTC: 168720, LTC: 5175540, DOGE: 68215100 },
        };
        assert.strictEqual(gateRegistry.activeAt(GATE, 'regtest', 'BTC', 0, null), true);
        for(const [network, coins] of Object.entries(heights))
            for(const [coin, height] of Object.entries(coins)){
                assert.strictEqual(gateRegistry.activeAt(GATE, network, coin, height - 1, null), false,
                    network + ' ' + coin + ' below');
                assert.strictEqual(gateRegistry.activeAt(GATE, network, coin, height, null), true,
                    network + ' ' + coin + ' at');
            }
    });

    for(const shape of SHAPES){
        it('refuses the ' + shape.name + ' leg and settles the rest, writing nothing for it', async function () {
            const world = makeLedgerWorld();
            const { legs } = await runShape(world, shape);
            assert.deepStrictEqual(legs, shape.legs);
            await assertNothingWritten(world, shape.legs.includes('valid'));
        });
    }

    it('refuses a leg with an empty TICK or AMOUNT by name', async function () {
        const world = makeLedgerWorld();
        const B = world.addr(1);
        assert.deepStrictEqual((await world.runSend(['0', '', '1', B], 0)).legs, ['invalid: TICK (required)']);
        assert.deepStrictEqual((await world.runSend(['0', 'FOO', '', B], 0)).legs, ['invalid: AMOUNT (required)']);
        assert.deepStrictEqual((await world.runSend(['0', 'FOO'], 0)).legs, ['invalid: AMOUNT (required)']);
        assert.deepStrictEqual((await world.runSend(['0', 'FOO', '0', ''], 0)).legs, [REFUSED]);
        assert.deepStrictEqual(world.credits(), []);
        assert.strictEqual(await world.closeBlock(), null);
    });
});

describe('SEND legs with a missing DESTINATION below the required-fields gate @regression @tier1', function () {
    beforeEach(function () {
        sinon.stub(getLogger(), 'info');
        stubGate(sinon, GATE, false);
    });
    afterEach(function () { sinon.restore(); });

    for(const shape of SHAPES.filter((s) => !s.absent)){
        it('still refuses the ' + shape.name + ' wire leg', async function () {
            const world = makeLedgerWorld();
            const { legs } = await runShape(world, shape);
            assert.deepStrictEqual(legs, shape.legs);
            await assertNothingWritten(world, shape.legs.includes('valid'));
        });
    }

    for(const shape of SHAPES.filter((s) => s.absent)){
        it('keeps the legacy verdict for the ' + shape.name + ' leg', async function () {
            const world = makeLedgerWorld();
            const { legs } = await runShape(world, shape);
            assert.deepStrictEqual(legs, shape.legs.map(() => 'valid'));
            assert.deepStrictEqual(world.credits().filter((c) => c.address === 'undefined').map((c) => c.amount), ['1']);
            assert.strictEqual(await world.closeBlock(), null);
        });
    }

    it('keeps the legacy verdict for a zero amount to an empty DESTINATION', async function () {
        const world = makeLedgerWorld();
        assert.deepStrictEqual((await world.runSend(['0', 'FOO', '0', ''], 0)).legs, ['valid']);
        assert.deepStrictEqual((await world.runSend(['0', 'FOO', '', ''], 0)).legs, ['valid']);
        assert.strictEqual(await world.closeBlock(), null);
    });

    it('keeps the verdict of an empty-DESTINATION leg already refused for another reason', async function () {
        const world = makeLedgerWorld();
        assert.deepStrictEqual((await world.runSend(['0', 'FOO', '1000', ''], 0)).legs, ['invalid: insufficient funds']);
        assert.deepStrictEqual((await world.runSend(['0', 'NOPE', '1', ''], 0)).legs, ['invalid: TICK (unknown)']);
    });

    it('refuses the empty shape below the BTC mainnet gate', async function () {
        sinon.restore();
        sinon.stub(getLogger(), 'info');
        const world = makeLedgerWorld({ network: 'mainnet', height: 981500 });
        assert.strictEqual(gateRegistry.activeAt(GATE, 'mainnet', 'BTC', 981500, null), false);
        const { legs } = await world.runSend(['2', 'FOO', '2', world.addr(1), 'FOO', '1', ''], 2);
        assert.deepStrictEqual(legs, ['valid', REFUSED]);
        await assertNothingWritten(world, true);
    });
});

// A contract's SEND reaches the handler flagged IS_EMISSION; its empty DESTINATION is refused only
// from the required-fields gate, so below it the leg keeps its legacy verdict and ledger rows.
describe('SEND legs emitted by a contract with an empty DESTINATION @regression @tier1', function () {
    beforeEach(function () { sinon.stub(getLogger(), 'info'); });
    afterEach(function () { sinon.restore(); });

    for(const [network, height] of Object.entries({ testnet: 168719, mainnet: 982199 })){
        it('keeps the legacy verdict for an emitted leg below the gate on BTC ' + network, async function () {
            const world = makeLedgerWorld({ network, height });
            assert.strictEqual(gateRegistry.activeAt(GATE, network, 'BTC', height, null), false);
            const { legs } = await world.runSend(['0', 'FOO', '1', '', ''], 0, { IS_EMISSION: true });
            assert.deepStrictEqual(legs, ['valid']);
            assert.deepStrictEqual(world.credits(), [{ address: null, tick_id: 7, amount: '1' }]);
            assert.strictEqual(world.balanceOf(world.SOURCE), '99');
        });
    }

    it('refuses an emitted leg from the gate and settles its other legs', async function () {
        const world = makeLedgerWorld();
        const { legs } = await world.runSend(['2', 'FOO', '2', world.addr(1), 'FOO', '1', ''], 2, { IS_EMISSION: true });
        assert.deepStrictEqual(legs, ['valid', REFUSED]);
        await assertNothingWritten(world, true);
    });

    it('refuses a wire leg of the same shape below the gate', async function () {
        const world = makeLedgerWorld({ network: 'testnet', height: 168719 });
        const { legs } = await world.runSend(['0', 'FOO', '1', '', ''], 0);
        assert.deepStrictEqual(legs, [REFUSED]);
        await assertNothingWritten(world, false);
    });
});
