// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

/*
 * The published landed time sits at or below the clock of every later
 * block. Driven through the real getlatestblock readings over an in-memory
 * blocks table, the real landing barrier and the real price reader.
 */

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const HubDbSync        = require('../../../../../src/hub/hub_db_sync.js');
const Database         = require('../../../../../src/db');
const Utility          = require('../../../../../src/utility');
const { buildSystemRpc } = require('../../../../../src/api/rpc/system.js');
const { fakeIndexer }  = require('../../../api/rpc/helpers/fake_indexer.js');
const { getTestConfig } = require('../../../../fixtures/config');

const S = 1797000000;
const LTC_MAINNET_HEIGHT = 3300000;
const LTC_TESTNET_HEIGHT = 4950000;

// A database over a fixed stamp table: the real Database block-time
// readers, answered from memory.
function chainDb(network, stamps) {
    const config = getTestConfig();
    config['NETWORK'] = network;
    config['COIN'] = 'DOGE';
    const util = new Utility();
    sinon.stub(util, 'logError');
    const db = new Database('127.0.0.1', 3306, 'xchain_doge', 'u', 'p', { config, util });
    sinon.stub(db, 'doQueryStrict').callsFake(async (query, args) => {
        if (/SELECT block_time from blocks where block_index=\?/i.test(query)) {
            const t = stamps.get(Number(args[0]));
            return t === undefined ? [] : [{ block_time: t }];
        }
        if (/WHERE block_index < \? AND block_time IS NOT NULL/i.test(query)) {
            const below = Number(args[0]);
            const out = [];
            for (let h = below - 1; h >= 0 && out.length < Number(args[1]); h--) {
                if (stamps.has(h)) out.push({ block_time: stamps.get(h) });
                else break;
            }
            return out;
        }
        throw new Error('unexpected query: ' + query);
    });
    return db;
}

// The getlatestblock readings of an indexer whose outbox is empty through
// `indexerTip`, whose decoder has seen `decoderTip`, and whose decoder holds PRICE rows
// at `priceBlocks`.
async function readings(db, { indexerTip, decoderTip, priceBlocks = [] }) {
    const view = Object.assign(Object.create(db), {
        apiView: undefined,
        getLatestBlockIndex: async () => indexerTip,
        getHubPushDeliveryFrontier: async () => ({ undelivered: 0, unresolved: 0, min_block: null }),
    });
    const decoderView = Object.assign(Object.create(db), {
        apiView: undefined,
        getFirstPriceBlockAfter: async (from, to) => {
            const hit = priceBlocks.filter(b => b > from && b <= to).sort((a, b) => a - b);
            return hit.length ? hit[0] : null;
        },
    });
    const indexer = fakeIndexer({ view, decoderView, lastDecoderBlock: decoderTip });
    const res = await buildSystemRpc({ indexer, liveness: {} }).getlatestblock();
    return { delivered: res.hub_push_delivered, clear: res.price_landing_clear };
}

// The reading a hub publishes from the two, with the clear frontier gate armed.
function hubReading({ delivered, clear }) {
    if (clear === null) return delivered;
    if (delivered !== null && clear.block <= delivered.block) return delivered;
    return clear;
}

function readerSync(network) {
    const sync = new HubDbSync({ doQuery: async () => [] }, { enabled: true, network: network, coin: 'LTC' });
    sync.enabled = true;
    return sync;
}

// Every later landing block whose clock the published time reaches or passes. A block at
// time t is released when the published time exceeds t, and a batch landing in block p is
// selectable at t when clock(p) <= t; the result is empty when the published time stays
// at or below every later clock.
async function releasedAheadOfLanding(db, network, height, published, laterBlocks) {
    const sync = readerSync(network);
    sync.noteLanded({ DOGE: published });
    const out = [];
    for (const p of laterBlocks) {
        const clock = Number(await db.getBlockTime(p));
        if (sync.landingSyncSatisfied(height, clock))
            out.push({ published: published.block, later: p, clock: clock, landed: published.protocol_time });
    }
    return out;
}

// One minute blocks, with a PRICE batch in block 1018.
function invertedStamps(lead) {
    const stamps = new Map();
    for (let h = 990; h <= 1016; h++) stamps.set(h, S + 60 * (h - 1000));
    stamps.set(1017, S + 60 * 17 + lead);
    stamps.set(1018, S + 60 * 18 - 90);
    stamps.set(1019, S + 60 * 19);
    return stamps;
}

// Rounds 7000 to 7005 landed earlier; 7006 to 7010 ride the batch in block 1018.
function priceRows(laterStamp) {
    const out = [];
    for (let n = 7000; n <= 7010; n++) {
        const later = n >= 7006;
        out.push({ coin_pair: 'LTC/USD', price: String(100 + n - 7000), round_number: n,
                   block_timestamp: S - 3600 + (n - 7000) * 60, reference_block: 960000 + n,
                   batch_block_time: later ? laterStamp : S + 300, status: 'finalized' });
    }
    return out;
}

function priceDb(rows) {
    const config = getTestConfig();
    config['NETWORK'] = 'mainnet';
    config['COIN'] = 'LTC';
    const util = new Utility();
    sinon.stub(util, 'logError');
    const db = new Database('127.0.0.1', 3306, 'xchain_ltc', 'u', 'p', { config, util });
    sinon.stub(db, 'doQueryStrict').callsFake(async (query, args) => {
        const bound = /batch_block_time > 0 AND batch_block_time <= \?/.test(query);
        const bt = bound ? Number(args[args.length - 1]) : null;
        return rows.filter(r => r.status === 'finalized' &&
                                (!bound || (r.batch_block_time > 0 && r.batch_block_time <= bt)))
                   .sort((a, b) => b.round_number - a.round_number).slice(0, 1);
    });
    return db;
}

// A deterministic chain that obeys the median rule: every stamp exceeds the median of
// the eleven before it. Most stamps track one minute spacing with jitter; a few lead.
function generatedStamps(seed, length) {
    let x = seed >>> 0;
    const rand = () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
    const stamps = new Map();
    const window = [];
    for (let h = 0; h < length; h++) {
        let t = S + 60 * h + Math.round((rand() - 0.5) * 300);
        if (rand() < 0.03) t += Math.round(rand() * 7000);
        if (window.length > 0) {
            const sorted = window.slice(-11).sort((a, b) => a - b);
            const mtp = sorted[Math.floor(sorted.length / 2)];
            if (t <= mtp) t = mtp + 1;
        }
        stamps.set(h, t);
        window.push(t);
    }
    return stamps;
}

// Each publish point from block 20 to 129 of a generated chain, checked against the thirty
// blocks after it.
async function generatedChainFindings(network, seed) {
    const height = network === 'mainnet' ? LTC_MAINNET_HEIGHT : LTC_TESTNET_HEIGHT;
    const db = chainDb(network, generatedStamps(seed, 160));
    const found = [];
    for (let c = 20; c < 130; c++) {
        const later = [];
        for (let p = c + 1; p <= c + 30; p++) later.push(p);
        const r = await readings(db, { indexerTip: c, decoderTip: c });
        found.push(...await releasedAheadOfLanding(db, network, height, hubReading(r), later));
    }
    return found;
}

describe('price landing published clock bounds every later landing block @regression @tier1', function () {

    afterEach(function () {
        sinon.restore();
    });

    it('the clear reading stays at or below the clock of every later landing block', async function () {
        const db = chainDb('mainnet', invertedStamps(120));
        const r = await readings(db, { indexerTip: 1016, decoderTip: 1017 });
        assert.strictEqual(hubReading(r).block, 1017);
        const found = await releasedAheadOfLanding(db, 'mainnet', LTC_MAINNET_HEIGHT, hubReading(r), [1018, 1019]);
        assert.deepStrictEqual(found, []);
    });

    it('the delivered reading stays at or below the clock of every later landing block', async function () {
        const db = chainDb('mainnet', invertedStamps(120));
        const r = await readings(db, { indexerTip: 1017, decoderTip: 1017 });
        assert.strictEqual(hubReading(r), r.delivered);
        const found = await releasedAheadOfLanding(db, 'mainnet', LTC_MAINNET_HEIGHT, r.delivered, [1018, 1019]);
        assert.deepStrictEqual(found, []);
    });

    it('a block the barrier releases reads the same round live and on replay', async function () {
        const db = chainDb('mainnet', invertedStamps(120));
        const r = await readings(db, { indexerTip: 1016, decoderTip: 1017, priceBlocks: [1018] });
        const laterClock = Number(await db.getBlockTime(1018));
        const t = laterClock + 10;
        const sync = readerSync('mainnet');
        sync.noteLanded({ DOGE: hubReading(r) });
        const opts = { blockTime: t, maxAgeSeconds: 0, selectByTime: true };
        const replay = await priceDb(priceRows(laterClock)).getLatestPrice('LTC/USD', LTC_MAINNET_HEIGHT, opts);
        assert.strictEqual(replay.roundNumber, 7010);
        if (sync.landingSyncSatisfied(LTC_MAINNET_HEIGHT, t)) {
            const live = await priceDb(priceRows(0)).getLatestPrice('LTC/USD', LTC_MAINNET_HEIGHT, opts);
            assert.deepStrictEqual(live, replay);
        }
    });

    for (const network of ['mainnet', 'testnet']) {
        it('holds over generated chains that obey the median rule on the ' + network + ' clock', async function () {
            for (const seed of [11, 29, 47]) {
                const found = await generatedChainFindings(network, seed);
                assert.deepStrictEqual(found.slice(0, 3), [], network + ' seed ' + seed + ': ' + found.length);
            }
        });
    }
});

describe('price landing published clock controls @regression @tier1', function () {

    afterEach(function () {
        sinon.restore();
    });

    it('the median clock and an equal stamp already hold', async function () {
        const testnet = chainDb('testnet', invertedStamps(120));
        const rt = await readings(testnet, { indexerTip: 1016, decoderTip: 1017 });
        assert.deepStrictEqual(
            await releasedAheadOfLanding(testnet, 'testnet', LTC_TESTNET_HEIGHT, hubReading(rt), [1018, 1019]), []);

        const equal = invertedStamps(120);
        equal.set(1018, equal.get(1017));
        const mainnet = chainDb('mainnet', equal);
        const rm = await readings(mainnet, { indexerTip: 1016, decoderTip: 1017 });
        assert.deepStrictEqual(
            await releasedAheadOfLanding(mainnet, 'mainnet', LTC_MAINNET_HEIGHT, hubReading(rm), [1018]), []);
    });
});
