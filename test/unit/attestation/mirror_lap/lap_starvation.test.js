// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// The ATTEST mirror lap scan against the starvation shapes: inert rows that cannot verify,
// placed at and before a victim's deadline with ground request ids, a relay-inflated pending
// set past 9,000 rows, unanswered requests, and a short-deadline flood that outruns the
// per-block budget. Every case drives the real Utility pass over ./helpers/lap_world.js.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const Utility = require('../../../../src/utility.js');
const { stubActiveAt } = require('../../../helpers/gate_modules.js');
const { LapWorld, hashOf } = require('./helpers/lap_world.js');

// Lap length in blocks: a readable request is examined within 2 * LAP - 1 blocks.
const LAP = 6;
const CHAIN_RESPONSE_KEY = 'attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_ACTIVATION';

function pinMirrorEra() { stubActiveAt(sinon, CHAIN_RESPONSE_KEY, false); }

async function run(world, from, to, perBlock) {
    const util = new Utility();
    for (let b = from; b <= to; b++) {
        if (perBlock) perBlock(b);
        await world.block(util, b);
    }
}

function missed(world, victims) {
    return victims.filter(v => !world.binds.has(v.id) || world.binds.get(v.id) > v.deadline);
}

// The id-ground attack: `inert` rows with ids that sort low, all at the victim's deadline,
// plus one inert guard row at every earlier deadline, and a victim whose id sorts high.
async function sameDeadlineAttack(inert, grind) {
    const world = new LapWorld();
    const BV = 2000, DV = BV + 20;
    for (let i = 0; i < inert; i++) {
        const id = grind ? '0' + hashOf('atk:' + i).slice(1) : hashOf('atk:' + i);
        world.add({ id, block: DV - 100 + Math.floor(i / 10), deadline: DV, kind: 'inert' });
    }
    for (let d = BV; d < DV; d++) world.add({ id: hashOf('guard:' + d), block: d - 50, deadline: d, kind: 'inert' });
    const victim = { id: 'f' + hashOf('victim').slice(1), deadline: DV };
    world.add({ id: victim.id, block: BV, deadline: DV });
    await run(world, BV, DV);
    return { world, victim };
}

describe('ATTEST mirror lap scan: inert rows cannot starve a bindable request', function () {
    this.timeout(120000);
    beforeEach(pinMirrorEra);
    afterEach(function () { sinon.restore(); });

    it('binds a victim behind 200 id-ground inert rows at its own deadline and a guard row at every earlier one', async function () {
        const { world, victim } = await sameDeadlineAttack(200, true);
        assert.deepStrictEqual(missed(world, [victim]), [], 'victim expired unbound');
        assert.strictEqual(world.binds.get(victim.id), 2000, 'the whole set fits one block, so it binds at once');
    });

    it('binds the victim behind 600 inert rows at its deadline without id grinding', async function () {
        const { world, victim } = await sameDeadlineAttack(600, false);
        assert.deepStrictEqual(missed(world, [victim]), [], 'victim expired unbound');
        assert.ok(world.binds.get(victim.id) <= 2000 + 2 * LAP - 1);
    });

    it('binds every victim when 2,000 id-ground inert rows sit at and before each victim deadline', async function () {
        const world = new LapWorld();
        const BV = 3000;
        for (let i = 0; i < 2000; i++) {
            world.add({ id: '0' + hashOf('atk2:' + i).slice(1), block: BV - 80 + Math.floor(i / 25),
                        deadline: BV + (i % 41), kind: 'inert' });
        }
        const victims = [];
        await run(world, BV, BV + 60, (b) => {
            if (b > BV + 40) return;
            const v = { id: 'f' + hashOf('v2:' + b).slice(1), deadline: b + 20, ready: b + 2 };
            world.add({ id: v.id, block: b, deadline: v.deadline, readyAt: v.ready });
            victims.push(v);
        });
        assert.deepStrictEqual(missed(world, victims).map(v => v.id), [], 'a victim expired unbound');
        for (const v of victims)
            assert.ok(world.binds.get(v.id) <= v.ready + 2 * LAP - 1, 'bound later than two laps after readable');
    });
});

// The relay shape: `perBlock` relay rows a block with 100-block deadlines and one 20-block
// request a block readable two blocks after admission, warmed for 100 blocks then run for 120.
async function relayLoad(perBlock, kind) {
    const world = new LapWorld();
    const START = 2000, WARM = 100, RUN = 120, victims = [];
    let peak = 0;
    const admit = (b) => {
        for (let i = 0; i < perBlock; i++)
            world.add({ id: hashOf('relay:' + b + ':' + i), block: b, deadline: b + 100, kind,
                        readyAt: b + 2, relay: true });
        const v = { id: hashOf('llm:' + b), block: b, deadline: b + 20 };
        world.add({ id: v.id, block: b, deadline: v.deadline, readyAt: b + 2 });
        victims.push(v);
    };
    for (let b = START - WARM; b < START; b++) admit(b);
    await run(world, START, START + RUN - 1, (b) => {
        admit(b);
        peak = Math.max(peak, world.pending(b).length);
    });
    const judged = victims.filter(v => v.block >= START && v.deadline < START + RUN);
    return { world, judged, peak };
}

describe('ATTEST mirror lap scan: relay-inflated pending sets', function () {
    this.timeout(300000);
    beforeEach(pinMirrorEra);
    afterEach(function () { sinon.restore(); });

    it('keeps every 20-block request inside its window under 140 inert relay rows a block', async function () {
        const { world, judged, peak } = await relayLoad(140, 'inert');
        assert.ok(peak > 9000, 'fixture assumption: the pending set passes 9,000 rows, saw ' + peak);
        assert.ok(judged.length >= 90);
        assert.deepStrictEqual(missed(world, judged).map(v => v.block), [], 'a 20-block request expired unbound');
    });

    it('keeps every 20-block request inside its window when the relay rows are never answered', async function () {
        const { world, judged, peak } = await relayLoad(140, 'none');
        assert.ok(peak > 9000, 'fixture assumption: the pending set passes 9,000 rows, saw ' + peak);
        assert.deepStrictEqual(missed(world, judged).map(v => v.block), [], 'a 20-block request expired unbound');
    });
});
