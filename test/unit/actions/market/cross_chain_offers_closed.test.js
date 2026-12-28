/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 ********************************************************************/

'use strict';

// Public networks refuse new cross-chain orders and swaps from one height per chain, and hand the hubs an
// empty book from the same height. Every wire runs through the real block-loop entry over the real rows.

const assert = require('assert');

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const ProtocolChanges = require('../../../../src/protocol_changes.js');
const { gateHeightMap, classifyGateMoves } = require('../../../../src/consensus/retroactive/gate_heights.js');
const { buildOrdersRpc } = require('../../../../src/api/rpc/orders.js');
const { buildWorld, runWire } = require('../../security_patterns/helpers/hostile_world.js');
const { addressFor } = require('../../security_patterns/helpers/wire_vectors.js');
const { recordingView, fakeIndexer } = require('../../api/rpc/helpers/fake_indexer.js');

const KEY     = 'cross_chain_offers_closed_activation.CROSS_CHAIN_OFFERS_CLOSED_ACTIVATION';
const HEIGHTS = {
    mainnet: { BTC: 982272, LTC: 3238988, DOGE: 6520420 },
    testnet: { BTC: 169121, LTC: 5206175, DOGE: 68219171 },
};
const CLOSED  = 'invalid: GET_COIN (cross-chain not enabled)';
const VENUES  = [['mainnet', 'BTC', 'LTC'], ['mainnet_doge', 'DOGE', 'BTC']];

const worldAt = (profile, height) => {
    const world = buildWorld(profile);
    world.profile = Object.assign({}, world.profile, { height });
    return world;
};
async function verdict(profile, height, wire){
    const world = worldAt(profile, height);
    try {
        const run = await runWire(world, wire(world), null, 1);
        assert.strictEqual(run.thrown, null, run.thrown && run.thrown.message);
        return run.status;
    } finally { await world.actions.shutdown(); }
}
async function withRuleOff(run){
    const real = ProtocolChanges.activeAt;
    ProtocolChanges.activeAt = (key, ...rest) => key === KEY ? false : real(key, ...rest);
    try { return await run(); } finally { ProtocolChanges.activeAt = real; }
}

const crossWires = (coin, other) => Object.fromEntries(['ORDER', 'SWAP'].map((kind) =>
    [kind, (w) => `${kind}|0|${coin}|TEST|1|0|${other}|OTHER|1|0|${w.destination}|1900000000|||m`]));
const untouchedWires = (coin, other) => ({
    'an order inside one chain': (w) => `ORDER|0|${coin}|TEST|1|0|${coin}|OTHER|1|0|${w.destination}|1900000000|||m`,
    'a swap inside one chain':   (w) => `SWAP|0|${coin}|TEST|1|0|${coin}|OTHER|1|0|${w.destination}|1900000000|||m`,
    'an order cancel':  () => 'ORDER|1|5|m',
    'a swap cancel':    () => 'SWAP|1|5|m',
    'an order edit':    () => 'ORDER|2|5|1900000000|||m',
    'a sweep of offers': (w) => `SWEEP|0|${w.destination}|0|0|1|1|0|m`,
    'a send':           (w) => `SEND|0|TEST|1|${w.destination}`,
    'a gas bridge lock':   () => `XBRIDGE|0|${other}|${addressFor('mainnet', other, 0x33)}|1|m`,
    'a gas bridge burn':   () => `XBRIDGE|1|${addressFor('mainnet', 'BTC', 0x33)}|1|m`,
    'a token bridge lock': () => `XBRIDGE|3|TEST|${other}|${addressFor('mainnet', other, 0x33)}|1|m`,
    'a token bridge burn': (w) => `XBRIDGE|4|TEST|${w.destination}|1|m`,
});

describe('cross-chain offers closed: the row @regression', function () {

    it('starts at the release height on all three chains on both public networks and never on regtest', function () {
        assert.strictEqual(ProtocolChanges.registry.unitOf(KEY), 'height');
        for(const [network, heights] of Object.entries(HEIGHTS))
            for(const [coin, height] of Object.entries(heights)){
                assert.strictEqual(ProtocolChanges.activeAt(KEY, network, coin, height - 1, null), false, network + ' ' + coin);
                assert.strictEqual(ProtocolChanges.activeAt(KEY, network, coin, height, null), true, network + ' ' + coin);
            }
        for(const coin of Object.keys(HEIGHTS.mainnet))
            assert.strictEqual(ProtocolChanges.activeAt(KEY, 'regtest', coin, 900000000, null), false, 'regtest ' + coin);
    });

    it('moves no block a node below the start height has already judged', function () {
        for(const [network, heights] of Object.entries(HEIGHTS))
            for(const [coin, height] of Object.entries(heights)){
                const current = gateHeightMap(ProtocolChanges, network, coin);
                const recorded = { ...current };
                delete recorded[KEY];
                assert.deepStrictEqual(classifyGateMoves({ recorded, current, tip: height - 1, blockTimes: [] }).refused, [], network + ' ' + coin);
            }
    });
});

describe('cross-chain offers closed: what the chain records @regression', function () {

    for(const [profile, coin, other] of VENUES){
        for(const [kind, wire] of Object.entries(crossWires(coin, other)))
            it('refuses a new cross-chain ' + kind + ' from the height, and not one block earlier, on ' + coin, async function () {
                assert.strictEqual(await verdict(profile, HEIGHTS.mainnet[coin], wire), CLOSED);
                assert.strictEqual(await verdict(profile, HEIGHTS.mainnet[coin] + 100000, wire), CLOSED);
                const before = await verdict(profile, HEIGHTS.mainnet[coin] - 1, wire);
                assert.notStrictEqual(before, CLOSED);
                assert.strictEqual(before, await withRuleOff(() => verdict(profile, HEIGHTS.mainnet[coin] - 1, wire)));
            });

        for(const [name, wire] of Object.entries(untouchedWires(coin, other)))
            it('gives ' + name + ' the verdict it gets without the rule on ' + coin, async function () {
                const status = await verdict(profile, HEIGHTS.mainnet[coin], wire);
                assert.strictEqual(status, await withRuleOff(() => verdict(profile, HEIGHTS.mainnet[coin], wire)));
                assert.notStrictEqual(status, CLOSED);
                if(coin === 'BTC' && ['an order inside one chain', 'a swap inside one chain', 'a send'].includes(name))
                    assert.strictEqual(status, 'valid', name);
            });
    }

    it('leaves cross-chain orders and swaps open on regtest', async function () {
        for(const wire of Object.values(crossWires('BTC', 'LTC')))
            assert.notStrictEqual(await verdict('regtest', 100, wire), CLOSED);
    });

    it('keeps offers opened before the testnet start cancellable after it', async function () {
        const cancelWires = [untouchedWires('BTC', 'LTC')['an order cancel'], untouchedWires('BTC', 'LTC')['a swap cancel']];
        for(const wire of cancelWires){
            const status = await verdict('testnet_history', HEIGHTS.testnet.BTC, wire);
            assert.strictEqual(status, await withRuleOff(() => verdict('testnet_history', HEIGHTS.testnet.BTC, wire)));
            assert.notStrictEqual(status, CLOSED);
        }
    });
});

describe('cross-chain offers closed: the list the hubs read @regression', function () {

    async function listAt(network, coin, tip){
        const offers = [{ action_index: 5, give_tick: 'FUFU', kind: 'order' }];
        const view = recordingView({ getLatestBlockIndex: tip, getPushGeneration: 3, getBlockTime: 1800000000,
            getOpenCrossChainOffers: offers, applyEffectiveOpenCrossChainOfferLists: undefined, getTickerId: 1, getTokenInfo: { DECIMALS: 4 } });
        const indexer = fakeIndexer({ view, util: { isNull: (v) => v === null || v === undefined } });
        indexer.config = Object.assign({}, indexer.config, { NETWORK: network, COIN: coin });
        const answer = await buildOrdersRpc({ indexer }).getopencrosschainorders({ limit: 500 });
        return { answer, read: view.calls.some((call) => call[0] === 'getOpenCrossChainOffers') };
    }

    it('serves the book below the height and a healthy empty answer from it on all public chains', async function () {
        for(const [network, heights] of Object.entries(HEIGHTS))
            for(const [coin, height] of Object.entries(heights)){
                const open = await listAt(network, coin, height - 1);
                assert.deepStrictEqual([open.answer.count, open.read], [1, true], network + ' ' + coin);
                const closed = await listAt(network, coin, height);
                assert.deepStrictEqual(closed, { read: false, answer: { latest_block_index: height, network,
                    count: 0, truncated: false, next_cursor: null, orders: [] } }, network + ' ' + coin);
            }
    });

    it('keeps serving the book on regtest', async function () {
        assert.strictEqual((await listAt('regtest', 'BTC', 990000)).answer.count, 1);
    });
});
