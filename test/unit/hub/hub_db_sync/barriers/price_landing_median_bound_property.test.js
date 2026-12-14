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
 * Over generated chains that obey the median rule, a block the strict rule releases must
 * not be able to select a batch from that block or any block after it. Driven through the
 * real landing barrier and the real price reader with the median-bound row armed; the
 * reader is handed the chain's stored stamps.
 */

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const HubDbSync    = require('../../../../../src/hub/hub_db_sync.js');
const Database     = require('../../../../../src/db');
const Utility      = require('../../../../../src/utility');
const protocolTime = require('../../../../../src/consensus/protocol_time.js');
const { stubActiveAt } = require('../../../../helpers/gate_modules.js');
const { MEDIAN_BOUND_GATE } = require('../../../../../src/db/prices/landed_median_bound.js');

const S = 1797000000;
const BASE = { mainnet: 6600000, testnet: 68200000 };
const LENGTH = 200;
const AHEAD = 30;

// Every stamp exceeds the median of the eleven before it, as the chain requires. Most stamps
// track one minute spacing with jitter; a few lead by up to two hours, and a few take the
// lowest stamp the rule allows.
function generatedStamps(seed, base) {
    let x = seed >>> 0;
    const rand = () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
    const stamps = new Map();
    const history = [];
    for (let i = 0; i < LENGTH; i++) {
        let t = S + 60 * i + Math.round((rand() - 0.5) * 300);
        if (rand() < 0.03) t += Math.round(rand() * 7000);
        const lowest = rand() < 0.05;
        if (history.length > 0) {
            const sorted = history.slice(-11).sort((a, b) => a - b);
            const mtp = sorted[Math.floor(sorted.length / 2)];
            if (lowest || t <= mtp) t = mtp + 1;
        }
        stamps.set(base + i, t);
        history.push(t);
    }
    return stamps;
}

// The protocol time a block's batch records: the raw stamp, or the median-time clock.
function clockOf(network, raw, h) {
    const below = [];
    for (let i = 1; i <= 11; i++) below.push(raw.get(h - i));
    return Number(protocolTime.protocolTime(network, raw.get(h), below));
}

// The strict bound a DOGE reader binds at block h: its comparison and its argument.
async function boundAt(network, raw, h, t) {
    const decoderDb = {
        getStoredBlockTimeWindows: async (keys, previous) => {
            const out = [];
            for (let i = 0; i <= previous; i++)
                out.push({ requested_block_index: keys[0], block_index: keys[0] - i, block_time: raw.get(keys[0] - i) });
            return out;
        },
    };
    const db = Object.assign(Object.create(Database.prototype),
        { config: { COIN: 'DOGE', NETWORK: network }, util: new Utility(), indexer: { decoderDb } });
    db.assertPriceBarrierNotSkipped = () => {};
    let seen = null;
    db.doQueryStrict = async (query, args) => {
        const m = /batch_block_time > 0 AND batch_block_time (<=?) \?/.exec(query);
        seen = { op: m[1], value: Number(args[args.length - 1]) };
        return [];
    };
    await db.getLatestPrice('BTC/USD', h, { blockTime: t });
    return seen;
}

// Each block the barrier releases on landed block h-1, against every block from h to h+30.
async function selectableLater(network, seed) {
    const base = BASE[network];
    const raw = generatedStamps(seed, base);
    const found = [];
    for (let h = base + 20; h < base + LENGTH - AHEAD; h++) {
        const sync = new HubDbSync({ doQuery: async () => [] }, { enabled: true, network, coin: 'DOGE' });
        sync.enabled = true;
        sync.noteLanded({ DOGE: { block: h - 1, protocol_time: clockOf(network, raw, h - 1) } });
        const t = clockOf(network, raw, h);
        assert.strictEqual(sync.landingSyncSatisfied(h, t), true, 'the barrier releases block ' + h);
        const b = await boundAt(network, raw, h, t);
        for (let p = h; p <= h + AHEAD; p++) {
            const s = clockOf(network, raw, p);
            if (b.op === '<' ? s < b.value : s <= b.value) found.push({ h, p, stamp: s, bound: b.value });
        }
    }
    return found;
}

describe('price landing: a released strict-rule block over generated chains @regression @tier1', function () {

    afterEach(function () {
        sinon.restore();
    });

    for (const network of ['mainnet', 'testnet']) {
        it('selects no batch from the block or a later one on the ' + network + ' clock', async function () {
            stubActiveAt(sinon, MEDIAN_BOUND_GATE, true);
            for (const seed of [11, 29, 47]) {
                const found = await selectableLater(network, seed);
                assert.deepStrictEqual(found.slice(0, 3), [], network + ' seed ' + seed + ': ' + found.length);
            }
        });
    }

    it('generates chains whose stamps are not in height order', function () {
        for (const seed of [11, 29, 47]) {
            const raw = generatedStamps(seed, BASE.mainnet);
            let inverted = 0;
            for (let h = BASE.mainnet + 20; h < BASE.mainnet + LENGTH - AHEAD; h++)
                for (let p = h + 1; p <= h + AHEAD; p++) if (raw.get(p) < raw.get(h)) inverted++;
            assert.ok(inverted > 0, 'seed ' + seed);
        }
    });
});
