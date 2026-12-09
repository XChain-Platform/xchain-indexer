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
// The rules the ATTEST mirror lap scan rests on: the considered set and the lap position do
// not depend on which inert rows a hub holds, the per-block cap counts binds and a request is
// dispatched at most once a block, and a lap ends within its block count whatever arrives.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const Utility = require('../../../../src/utility.js');
const { stubActiveAt } = require('../../../helpers/gate_modules.js');
const { LapWorld, hashOf } = require('./helpers/lap_world.js');

const LAP = 6;
const CHAIN_RESPONSE_KEY = 'attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_ACTIVATION';

async function run(world, from, to, perBlock) {
    const util = new Utility();
    for (let b = from; b <= to; b++) {
        if (perBlock) perBlock(world, b);
        await world.block(util, b);
    }
}

// Relay inert load, a steady trickle of valid requests, and a burst of 25 valid requests
// every tenth block so some blocks stop on the bind cap.
function mixedLoad(world, b) {
    for (let i = 0; i < 160; i++)
        world.add({ id: hashOf('mix:r:' + b + ':' + i), block: b, deadline: b + 100, kind: 'inert',
                    readyAt: b + 1, relay: true });
    const burst = (b % 10 === 0) ? 25 : 3;
    for (let i = 0; i < burst; i++)
        world.add({ id: hashOf('mix:v:' + b + ':' + i), block: b, deadline: b + 20, readyAt: b + 2 });
}

describe('ATTEST mirror lap scan: rules', function () {
    this.timeout(300000);
    beforeEach(function () { stubActiveAt(sinon, CHAIN_RESPONSE_KEY, false); });
    afterEach(function () { sinon.restore(); });

    it('binds the same requests at the same blocks and stages the same laps whether or not the hub holds the inert rows', async function () {
        const holding = new LapWorld({ holdInert: true });
        const missing = new LapWorld({ holdInert: false });
        for (const world of [holding, missing]) await run(world, 4000, 4100, mixedLoad);
        assert.ok(missing.binds.size > 300, 'fixture assumption: the load binds, saw ' + missing.binds.size);
        assert.ok([...missing.bindsPerBlock().values()].some(n => n === 10), 'fixture assumption: some block fills the cap');
        assert.deepStrictEqual([...missing.binds.entries()].sort(), [...holding.binds.entries()].sort(),
            'a node whose hub lacks the inert rows binds a different set or at a different block');
        assert.deepStrictEqual(missing.lapHistory, holding.lapHistory,
            'the lap position depends on which inert rows a hub holds');
    });

    it('charges the cap to binds, dispatches a request once a block, and resumes after the tenth bind', async function () {
        const world = new LapWorld();
        const order = [];
        for (let i = 0; i < 80; i++) {
            const kind = (i % 8 < 3) ? 'valid' : 'inert';
            world.add({ id: hashOf('cap:' + i), block: 5000, deadline: 5100, kind });
            order.push({ id: hashOf('cap:' + i), kind });
        }
        await run(world, 5000, 5000);
        const validIds = order.filter(o => o.kind === 'valid').map(o => o.id);
        const firstBlock = validIds.filter(id => world.binds.get(id) === 5000);
        assert.deepStrictEqual(firstBlock, validIds.slice(0, 10), 'the first ten bindable in order bind, past the inert rows');
        const lap = JSON.parse(world.lapHistory[0].lap);
        const tenth = world.requests.find(r => r.request_id === validIds[9]);
        assert.deepStrictEqual(lap.after, { block_index: 5000, action_index: tenth.action_index },
            'the lap resumes after the tenth bind');
        await run(world, 5001, 5002);
        assert.deepStrictEqual(validIds.filter(id => world.binds.get(id) === 5001), validIds.slice(10, 20));
        assert.deepStrictEqual(validIds.filter(id => world.binds.get(id) === 5002), validIds.slice(20));
        const seen = new Set();
        for (const d of world.dispatches) {
            const key = d.block + ':' + d.id;
            assert.ok(!seen.has(key), 'dispatched twice in one block: ' + key);
            seen.add(key);
        }
        for (const n of world.bindsPerBlock().values()) assert.ok(n <= 10);
    });

    it('ends every lap within six blocks under a deadline-one flood that outruns the per-block budget', async function () {
        const world = new LapWorld();
        const victims = [];
        await run(world, 6000, 6080, (w, b) => {
            for (let i = 0; i < 3000; i++)
                w.add({ id: hashOf('flood:' + b + ':' + i), block: b, deadline: b + 1, kind: 'inert', relay: true });
            if (b > 6050) return;
            const v = { id: hashOf('fv:' + b), ready: b + 2, deadline: b + 20 };
            w.add({ id: v.id, block: b, deadline: v.deadline, readyAt: v.ready });
            victims.push(v);
        });
        const spans = new Map();
        world.lapHistory.forEach(h => {
            if (!h.lap) return;
            const start = JSON.parse(h.lap).lap_start;
            spans.set(start, Math.max(spans.get(start) || 0, h.block - start + 1));
        });
        assert.ok(spans.size > 5, 'fixture assumption: laps carry across blocks, saw ' + spans.size);
        for (const [start, span] of spans) assert.ok(span <= LAP, 'lap from ' + start + ' carried ' + span + ' blocks');
        for (const v of victims)
            assert.ok(world.binds.get(v.id) <= v.ready + 2 * LAP - 1, 'victim ' + v.id.slice(0, 8) + ' bound late or never');
    });
});
