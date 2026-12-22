// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// SEND's gated totals against a DESTINATION spelled like an Object.prototype member. The totals
// table once wrote a __proto__ recipient's sum onto Object.prototype, so every later for-in in
// the process met an extra key and a restarted node judged differently from a running one.

'use strict';

process.env.INDEXER_COIN    = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');

const sendLegs = require('../../../../src/actions/send/legs.js');
const { createMockIndexer } = require('../../../fixtures/mocks');
const { sharedState, judgeSend } = require('./helpers/proto_destination_run.js');

const CHILD = path.join(__dirname, 'helpers', 'proto_destination_run.js');
const ARM = 'XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION';
const BAD_DESTINATION = 'invalid: DESTINATION (format)';
const INHERITED_TOTAL = 'TypeError: object is not iterable (cannot read property Symbol(Symbol.iterator))';
const MEMBER_DESTINATIONS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'];

// Judge the SEND in a fresh node process with the given regtest arm.
function judgeFresh(spec, arm){
    const env = Object.assign({}, process.env, { INDEXER_COIN: 'BTC', INDEXER_NETWORK: 'regtest' });
    if(arm === undefined) delete env[ARM];
    else env[ARM] = arm;
    const run = spawnSync(process.execPath, [CHILD, JSON.stringify(spec)], { env, encoding: 'utf8' });
    assert.strictEqual(run.status, 0, run.stderr);
    const lines = run.stdout.trim().split('\n');
    return JSON.parse(lines[lines.length - 1]);
}

// Judge the SEND twice here and once in a fresh process; all three must agree and leave no trace.
async function judgeEverywhere(spec, arm){
    const before = sharedState();
    const first = await withArm(arm, () => judgeSend(spec));
    const second = await withArm(arm, () => judgeSend(spec));
    const fresh = judgeFresh(spec, arm);
    assert.deepStrictEqual(sharedState(), before, 'this process keeps clean prototypes');
    assert.deepStrictEqual(fresh.shared, before, 'a fresh process keeps clean prototypes');
    assert.deepStrictEqual(second, first, 'a repeat in one process judges the same');
    assert.deepStrictEqual(fresh.verdict, first, 'a fresh process judges the same');
    return first;
}

async function withArm(value, fn){
    const saved = process.env[ARM];
    if(value === undefined) delete process.env[ARM];
    else process.env[ARM] = value;
    try {
        return await fn();
    } finally {
        if(saved === undefined) delete process.env[ARM];
        else process.env[ARM] = saved;
    }
}

function totalsOf(sends, casefold, data = {}){
    const indexer = createMockIndexer();
    const ticks = { TEST: { TICK_ID: 7, DECIMALS: 0 } };
    return sendLegs.gatedTotalsByTickId.call({ util: indexer.util, config: indexer.config },
        sends, ticks, data, casefold);
}

describe('SEND gated totals for a prototype-named DESTINATION @regression @tier1', function () {
    this.timeout(30000);

    it('keys every member-named recipient as an own key and writes no shared object', function () {
        const before = sharedState();
        const sends = MEMBER_DESTINATIONS.map((name) => ['TEST', '5', name, null]);
        const totals = totalsOf(sends.concat(sends), false);

        assert.deepStrictEqual(Object.keys(totals).sort(), MEMBER_DESTINATIONS.slice().sort());
        for(const name of MEMBER_DESTINATIONS)
            assert.strictEqual(String(totals[name][7]), '10', name);
        assert.strictEqual(Object.getPrototypeOf(totals), null);
        assert.deepStrictEqual(sharedState(), before);
    });

    it('folds a cased __PROTO__ into the own __proto__ key under the address identity policy', function () {
        const before = sharedState();
        const totals = totalsOf([['TEST', '5', '__PROTO__', null], ['TEST', '2', '__proto__', null]], true);

        assert.deepStrictEqual(Object.keys(totals), ['__proto__']);
        assert.strictEqual(String(totals['__proto__'][7]), '7');
        assert.deepStrictEqual(sharedState(), before);
    });

    it('refuses a top-level SEND to __proto__ on its DESTINATION alone, here and fresh', async function () {
        const verdict = await judgeEverywhere({ params: ['0', 'TEST', '5', '__proto__', ''] });
        assert.deepStrictEqual(verdict, { threw: null, status: BAD_DESTINATION, rows: [BAD_DESTINATION] });
    });

    it('settles a valid leg beside a __proto__ leg, here and fresh', async function () {
        const verdict = await judgeEverywhere({ params: ['2', 'TEST', '5', '__proto__', 'TEST', '1', 'D0', ''] });
        assert.deepStrictEqual(verdict.rows, [BAD_DESTINATION, 'valid']);
    });

    it('keeps the emission failure of an emitted SEND to __proto__ below the activation', async function () {
        for(const name of ['__proto__', '__PROTO__']){
            const verdict = await judgeEverywhere({ params: ['0', 'TEST', '5', name, ''], emission: true });
            assert.deepStrictEqual(verdict, { threw: INHERITED_TOTAL, status: null, rows: [] }, name);
        }
    });

    it('refuses an emitted SEND to __proto__ on its DESTINATION from the activation', async function () {
        const verdict = await judgeEverywhere({ params: ['0', 'TEST', '5', '__proto__', ''], emission: true }, '0');
        assert.deepStrictEqual(verdict, { threw: null, status: BAD_DESTINATION, rows: [BAD_DESTINATION] });
    });
});
