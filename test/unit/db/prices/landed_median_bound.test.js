// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

/*
 * The median bound: the argument of the strict landed bound on a block read under the
 * strict rule, its identity below the row and on a median-time network, and its reads.
 */

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const Database     = require('../../../../src/db');
const Utility      = require('../../../../src/utility');
const protocolTime = require('../../../../src/consensus/protocol_time.js');
const { stubActiveAt } = require('../../../helpers/gate_modules.js');
const { rethrowIfInfraFault } = require('../../../../src/consensus/fault_guard.js');
const { MEDIAN_BOUND_GATE, medianBound } = require('../../../../src/db/prices/landed_median_bound.js');

const S = 1797000000;
const HEIGHT = { mainnet: 6600000, testnet: 68200000 };

// Blocks h-11 .. h one minute apart, with block h `lead` seconds ahead of its slot.
function stamps(h, lead) {
    const m = new Map();
    for (let i = -11; i <= 0; i++) m.set(h + i, S + 60 * i);
    m.set(h, S + lead);
    return m;
}

function decoder(raw) {
    const calls = [];
    return {
        calls,
        getStoredBlockTimeWindows: async (keys, previous, opts) => {
            calls.push({ keys, previous, opts });
            const out = [];
            for (let i = 0; i <= previous; i++) {
                const t = raw.get(keys[0] - i);
                if (t !== undefined) out.push({ requested_block_index: keys[0], block_index: keys[0] - i, block_time: t });
            }
            return out;
        },
    };
}

// A DOGE price reader whose statements are recorded and answered empty.
function reader(network, raw) {
    const config = { COIN: 'DOGE', NETWORK: network };
    const dec = decoder(raw);
    const db = Object.assign(Object.create(Database.prototype),
        { config, util: new Utility(), indexer: { decoderDb: dec } });
    const statements = [];
    db.doQueryStrict = async (query, args) => { statements.push({ query, args }); return []; };
    db.assertPriceBarrierNotSkipped = () => {};
    return { db, dec, statements };
}

// Every statement a block's reads issue: both getLatestPrice branches and the FIAT window.
async function blockReads(network, raw, h) {
    const r = reader(network, raw);
    const t = Number(protocolTime.protocolTime(network, raw.get(h),
        [...Array(11).keys()].map(i => raw.get(h - 1 - i))));
    await r.db.getLatestPrice('BTC/USD', h, { blockTime: t });
    await r.db.getLatestPrice('BTC/USD', h, { blockTime: t, selectByTime: true });
    await r.db.getPricesInTimeRange('BTC/USD', t - 600, t, { blockIndex: h, blockTime: t });
    return { t, statements: r.statements, windowReads: r.dec.calls.length };
}

describe('median bound: the strict bound argument @regression @tier1', function () {

    it('binds under the median of the block and the ten below it, and under the block itself', function () {
        const window = [S + 120, S - 60, S - 120, S - 180, S - 240, S - 300, S - 360, S - 420, S - 480, S - 540, S - 600];
        assert.strictEqual(medianBound(S + 120, window), S - 300 + 1);
        const atMedian = [S, S - 60, S - 120, S - 180, S - 240, S - 300, S + 60, S + 120, S + 180, S + 240, S + 300];
        assert.strictEqual(protocolTime.medianTimePast(atMedian), S);
        assert.strictEqual(medianBound(S, atMedian), S);
    });

    it('answers null for a short or unreadable window', function () {
        assert.strictEqual(medianBound(S, [S, S - 60]), null);
        assert.strictEqual(medianBound(S, new Array(11).fill(0)), null);
        assert.strictEqual(medianBound(Number.NaN, new Array(11).fill(S)), null);
    });

    it('never binds under a median-time clock, for any stamps and any window length', function () {
        let x = 7;
        const rand = () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
        for (let n = 0; n < 4000; n++) {
            const k = n % 12;
            const raw = S + Math.round((rand() - 0.5) * 20000);
            const below = Array.from({ length: k }, () => S + Math.round((rand() - 0.5) * 20000));
            const t = protocolTime.protocolTime('testnet', raw, below);
            const m = protocolTime.medianTimePast([raw].concat(below.slice(0, 10)));
            assert.strictEqual(Math.min(t, m + 1), t, JSON.stringify({ raw, below }));
        }
    });
});

describe('median bound: reads below the row and on a median-time network @regression @tier1', function () {

    afterEach(function () {
        sinon.restore();
    });

    it('leaves every statement and argument unchanged on mainnet below the row', async function () {
        const h = HEIGHT.mainnet;
        const r = await blockReads('mainnet', stamps(h, 120), h);
        assert.strictEqual(r.windowReads, 0);
        assert.strictEqual(r.statements.length, 3);
        for (const s of r.statements) {
            assert.ok(/batch_block_time > 0 AND batch_block_time < \?/.test(s.query));
            assert.strictEqual(s.args[s.args.length - 1], r.t);
        }
    });

    it('leaves every testnet statement and argument byte-identical with the row armed', async function () {
        const h = HEIGHT.testnet;
        const before = await blockReads('testnet', stamps(h, 120), h);
        stubActiveAt(sinon, MEDIAN_BOUND_GATE, true);
        const after = await blockReads('testnet', stamps(h, 120), h);
        assert.strictEqual(after.windowReads, 0);
        assert.deepStrictEqual(after.statements, before.statements);
    });
});

describe('median bound: armed reads @regression @tier1', function () {

    afterEach(function () {
        sinon.restore();
    });

    it('binds every branch on the capped clock with the row armed on mainnet', async function () {
        const h = HEIGHT.mainnet;
        stubActiveAt(sinon, MEDIAN_BOUND_GATE, true);
        const r = await blockReads('mainnet', stamps(h, 120), h);
        for (const s of r.statements) assert.strictEqual(s.args[s.args.length - 1], S - 300 + 1);
    });

    it('reads the stamp window once per block however many reads the block makes', async function () {
        const h = HEIGHT.mainnet;
        stubActiveAt(sinon, MEDIAN_BOUND_GATE, true);
        const counts = [];
        for (const reads of [2, 12]) {
            const r = reader('mainnet', stamps(h, 120));
            for (let i = 0; i < reads; i++) await r.db.getLatestPrice('BTC/USD', h, { blockTime: S + 120 });
            counts.push(r.dec.calls.length);
            r.db.indexer.decoderDb.clearBlockTimeCache = Database.prototype.clearBlockTimeCache;
            r.db.indexer.decoderDb.clearBlockTimeCache();
            await r.db.getLatestPrice('BTC/USD', h, { blockTime: S + 120 });
            counts.push(r.dec.calls.length);
        }
        assert.deepStrictEqual(counts, [1, 2, 1, 2]);
    });

    it('refuses the read when a stamp in the window is missing', async function () {
        const h = HEIGHT.mainnet;
        stubActiveAt(sinon, MEDIAN_BOUND_GATE, true);
        const raw = stamps(h, 120);
        raw.delete(h - 4);
        const r = reader('mainnet', raw);
        await assert.rejects(r.db.getLatestPrice('BTC/USD', h, { blockTime: S + 120 }), /no stored stamp for block/);
        assert.strictEqual(r.statements.length, 0);
    });
});

describe('median bound: refusals and the window memo @regression @tier1', function () {

    afterEach(function () {
        sinon.restore();
    });

    it('raises the refusal as an infra fault, so a catch that records a verdict rethrows it', async function () {
        const h = HEIGHT.mainnet;
        stubActiveAt(sinon, MEDIAN_BOUND_GATE, true);
        const raw = stamps(h, 120);
        raw.delete(h - 4);
        let caught = null;
        try { await reader('mainnet', raw).db.getLatestPrice('BTC/USD', h, { blockTime: S + 120 }); }
        catch (e) { caught = e; }
        assert.ok(caught, 'the read is refused');
        assert.throws(() => rethrowIfInfraFault(caught), /no stored stamp for block/);
    });

    it('does not keep a window read that a block-time clear overtook', async function () {
        const h = HEIGHT.mainnet;
        stubActiveAt(sinon, MEDIAN_BOUND_GATE, true);
        const r = reader('mainnet', stamps(h, 120));
        const dec = r.db.indexer.decoderDb;
        const answer = dec.getStoredBlockTimeWindows;
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        dec.getStoredBlockTimeWindows = async (...args) => { await gate; return answer(...args); };
        const inFlight = r.db.getLatestPrice('BTC/USD', h, { blockTime: S + 120 });
        Database.prototype.clearBlockTimeCache.call(dec);
        release();
        await inFlight;
        dec.getStoredBlockTimeWindows = answer;
        await r.db.getLatestPrice('BTC/USD', h, { blockTime: S + 120 });
        assert.strictEqual(dec.calls.length, 2, 'the read after the clear goes back to the stored blocks');
    });
});
