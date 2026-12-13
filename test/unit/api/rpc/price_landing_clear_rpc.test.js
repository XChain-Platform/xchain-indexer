/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 * The price_landing_clear field of getlatestblock.
 */

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const observability = require('../../../../src/observability/index.js');
const { buildSystemRpc } = require('../../../../src/api/rpc/system.js');
const { recordingView, fakeIndexer } = require('./helpers/fake_indexer.js');

function rpcFor({ delivered, firstPrice, decoderTip, getBlockTime, getPreviousBlockTimes, scanFn }) {
    const view = recordingView({
        getLatestBlockIndex: 105,
        getHubPushDeliveryFrontier: { undelivered: 1, min_block: delivered + 1, unresolved: 0 },
        getBlockTime: (b) => 1000 + b,
        getPreviousBlockTimes: (b) => Array(11).fill(1000 + b),
    });
    const decoderView = recordingView({
        getFirstPriceBlockAfter: scanFn || (() => firstPrice),
        getBlockTime: getBlockTime || ((b) => 2000 + b),
        getPreviousBlockTimes: getPreviousBlockTimes || ((b) => Array(11).fill(2000 + b)),
    });
    const indexer = fakeIndexer({ view, decoderView, lastDecoderBlock: decoderTip });
    return { rpc: buildSystemRpc({ indexer, liveness: {} }), decoderView, indexer };
}

describe('getlatestblock price_landing_clear @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('stops short of the first PRICE block above the delivered frontier', async function () {
        const { rpc, decoderView } = rpcFor({ delivered: 100, firstPrice: 104, decoderTip: 110 });
        const res = await rpc.getlatestblock();
        assert.deepStrictEqual(res.price_landing_clear, { block: 103, protocol_time: 2103 });
        assert.deepStrictEqual(decoderView.calls[0], ['getFirstPriceBlockAfter', 100, 110]);
    });

    it('reports the decoder tip when no PRICE block lies above the frontier', async function () {
        const { rpc } = rpcFor({ delivered: 100, firstPrice: null, decoderTip: 110 });
        assert.deepStrictEqual((await rpc.getlatestblock()).price_landing_clear, { block: 110, protocol_time: 2110 });
    });

    it('caps one scan and reports only the proven clear-through height', async function () {
        const { rpc, decoderView } = rpcFor({ delivered: 100, firstPrice: null, decoderTip: 1200 });
        assert.deepStrictEqual((await rpc.getlatestblock()).price_landing_clear, { block: 1100, protocol_time: 3100 });
        assert.deepStrictEqual(decoderView.calls[0], ['getFirstPriceBlockAfter', 100, 1100]);
    });

    it('shares concurrent scans for the same frontier and bound', async function () {
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        const scanFn = sinon.stub().returns(pending);
        const { rpc } = rpcFor({ delivered: 100, decoderTip: 110, scanFn });
        const first = rpc.getlatestblock();
        const second = rpc.getlatestblock();
        await new Promise(resolve => setImmediate(resolve));
        assert.strictEqual(scanFn.callCount, 1);
        release(null);
        await Promise.all([first, second]);
    });

    it('starts a new scan when the decoder bound changes', async function () {
        const scanFn = sinon.stub().resolves(null);
        const { rpc, indexer } = rpcFor({ delivered: 100, decoderTip: 110, scanFn });
        await rpc.getlatestblock();
        indexer.lastDecoderBlock = 111;
        await rpc.getlatestblock();
        assert.strictEqual(scanFn.callCount, 2);
    });

    it('is null while the decoder tip is unknown', async function () {
        const { rpc } = rpcFor({ delivered: 100, firstPrice: null, decoderTip: null });
        assert.strictEqual((await rpc.getlatestblock()).price_landing_clear, null);
    });

    it('is null when the delivered frontier is unknown', async function () {
        const view = recordingView({
            getLatestBlockIndex: 105,
            getHubPushDeliveryFrontier: { undelivered: 1, min_block: null, unresolved: 0 },
        });
        const rpc = buildSystemRpc({ indexer: fakeIndexer({ view, lastDecoderBlock: 110 }), liveness: {} });
        assert.strictEqual((await rpc.getlatestblock()).price_landing_clear, null);
    });

    it('is null and logged when the scan fails, leaving the rest of the answer intact', async function () {
        const error = sinon.stub(observability.getLogger(), 'error');
        const { rpc } = rpcFor({ delivered: 100, decoderTip: 110, scanFn: () => { throw new Error('gone'); } });
        const res = await rpc.getlatestblock();
        assert.strictEqual(res.price_landing_clear, null);
        assert.strictEqual(res.block_index, 105);
        assert.ok(error.calledOnce);
    });

    it('is null when the clear block has no protocol time', async function () {
        const { rpc } = rpcFor({ delivered: 100, firstPrice: null, decoderTip: 110, getBlockTime: () => false });
        assert.strictEqual((await rpc.getlatestblock()).price_landing_clear, null);
    });

    it('caps the published time at the median of the block and the ten below it', async function () {
        const window = [9000, 2110, 2109, 2108, 2107, 2106, 2105, 2104, 2103, 2102, 2101];
        const { rpc, decoderView } = rpcFor({ delivered: 100, firstPrice: null, decoderTip: 110,
            getBlockTime: () => 9000, getPreviousBlockTimes: () => window });
        assert.deepStrictEqual((await rpc.getlatestblock()).price_landing_clear, { block: 110, protocol_time: 2106 });
        assert.ok(decoderView.calls.some(c => c[0] === 'getPreviousBlockTimes' && c[1] === 111 && c[2] === 11));
    });

    it('is null when the stamp window below the clear block is empty', async function () {
        const { rpc } = rpcFor({ delivered: 100, firstPrice: null, decoderTip: 110, getPreviousBlockTimes: () => [] });
        assert.strictEqual((await rpc.getlatestblock()).price_landing_clear, null);
    });
});
