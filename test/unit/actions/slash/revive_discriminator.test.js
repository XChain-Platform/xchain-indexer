'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('node:assert/strict');
const eq = require('../../../../src/consensus/equivocation_header.js');
const gateRegistry = require('../../../../src/consensus/gate_registry.js');
const { resolveSlot } = require('../../../../src/actions/slash/resolve_slot.js');

const HISTORICAL_GATE =
    'slash_revive_historical_exemption_activation.SLASH_REVIVE_HISTORICAL_EXEMPTION_ACTIVATION';
const DISCRIMINATOR_GATE =
    'revive_discriminator_activation.REVIVE_DISCRIMINATOR_ACTIVATION';
const deps = { util: { isNull: value => value == null }, indexerDb: {}, config: {} };
const RELEASE_ROW = {
    mainnet: 0,
    'BTC:testnet': 165210,
    'LTC:testnet': 5133800,
    'DOGE:testnet': 68146200,
    testnet: 165210,
    regtest: 0,
};

function contentPairs(network){
    return [
        [eq.ENGINE_TAGS.DEX, 'id',
            'XMATCH|id|100|BTC|1||1|0|a|DOGE|2||2|0|b|10|' + network + '|swap|0|swap|0',
            'XMATCH|id|100|BTC|1||1|0|a|DOGE|2||2|0|b|20|' + network + '|swap|0|swap|0'],
        [eq.ENGINE_TAGS.BRIDGE, 'id',
            'XBRIDGE|id|100|XCHAIN|8|BTC|1|a|DOGE|b|1|10|' + network,
            'XBRIDGE|id|100|XCHAIN|8|BTC|1|a|DOGE|b|1|20|' + network],
        [eq.ENGINE_TAGS.XCALL, 'dispatch',
            'XCALL|DISPATCH|id|100|' + network + '|BTC|1|2|DOGE|3|m|hash|100|0|10',
            'XCALL|DISPATCH|id|100|' + network + '|BTC|1|2|DOGE|3|m|hash|100|0|20'],
        [eq.ENGINE_TAGS.XCALL, 'result',
            'XCALL|RESULT|id|100|' + network + '|DOGE|ok|hash|10',
            'XCALL|RESULT|id|100|' + network + '|DOGE|ok|hash|20'],
    ];
}

async function resolve(pair, historical, network, discriminatorHeight){
    deps.config = { NETWORK: network, COIN: 'BTC' };
    const activeAt = gateRegistry.activeAt;
    const get = gateRegistry.get;
    if(historical != null) gateRegistry.activeAt = (key, ...args) =>
        key === HISTORICAL_GATE ? historical : activeAt(key, ...args);
    if(discriminatorHeight != null) gateRegistry.get = key => key === DISCRIMINATOR_GATE
        ? { ...get(key), [network]: discriminatorHeight } : get(key);
    try {
        return await resolveSlot(deps, pair[0], pair[1], pair[2], pair[3],
            false, false, false, false, 1000);
    } finally {
        gateRegistry.activeAt = activeAt;
        gateRegistry.get = get;
    }
}

describe('SLASH revive discriminator', function(){
    it('arms the revive discriminator at the release boundaries', function(){
        assert.deepEqual(gateRegistry.get(DISCRIMINATOR_GATE), RELEASE_ROW);
        assert.equal(gateRegistry.activeAt(DISCRIMINATOR_GATE, 'mainnet', 'BTC', 1, null), true);
        assert.equal(gateRegistry.activeAt(DISCRIMINATOR_GATE, 'testnet', 'BTC', 165209, null), false);
        assert.equal(gateRegistry.activeAt(DISCRIMINATOR_GATE, 'testnet', 'BTC', 165210, null), true);
    });

    it('registers a separately gated historical exemption', function(){
        assert.deepEqual(gateRegistry.get(HISTORICAL_GATE), RELEASE_ROW);
        assert.equal(gateRegistry.activeAt(HISTORICAL_GATE, 'mainnet', 'BTC', 1, null), true);
        assert.equal(gateRegistry.activeAt(HISTORICAL_GATE, 'testnet', 'BTC', 165209, null), false);
        assert.equal(gateRegistry.activeAt(HISTORICAL_GATE, 'testnet', 'BTC', 165210, null), true);
    });

    it('treats legacy DEX, bridge and both XCALL revive pairs as distinct rounds', async function(){
        for(const pair of contentPairs('mainnet')){
            const result = await resolve(pair, true, 'mainnet', 200);
            assert.match(result.error, /distinct revive rounds/, pair[0] + ':' + pair[1]);
        }
    });

    it('protects every era when the exemption is armed before the discriminator', async function(){
        for(const pair of contentPairs('mainnet')){
            const result = await resolve(pair, true, 'mainnet', gateRegistry.UNARMED);
            assert.match(result.error, /distinct revive rounds/, pair[0] + ':' + pair[1]);
        }
    });

    it('keeps public-network behavior unchanged while both gates are unarmed', async function(){
        for(const pair of contentPairs('mainnet')){
            const result = await resolve(pair, false, 'mainnet');
            assert.deepEqual(result, { snapshotBlock: 100 }, pair[0] + ':' + pair[1]);
        }
    });

    it('keeps mainnet revive conflicts slashable after a genesis cutover', async function(){
        for(const pair of contentPairs('mainnet')){
            const result = await resolve(pair, null, 'mainnet');
            assert.deepEqual(result, { snapshotBlock: 100 }, pair[0] + ':' + pair[1]);
        }
    });

    it('keeps post-cutover same-key conflicts slashable', async function(){
        for(const pair of contentPairs('regtest')){
            const result = await resolve(pair, true, 'regtest');
            assert.deepEqual(result, { snapshotBlock: 100 }, pair[0] + ':' + pair[1]);
        }
    });

    it('does not exempt malformed or equal effective-time content', async function(){
        const pair = contentPairs('mainnet')[1];
        const equal = pair.slice();
        equal[3] = equal[2].replace('|a|DOGE|', '|z|DOGE|');
        assert.deepEqual(await resolve(equal, true, 'mainnet'), { snapshotBlock: 100 });
        const malformed = pair.slice();
        malformed[3] = malformed[3].replace('|20|mainnet', '|later|mainnet');
        assert.deepEqual(await resolve(malformed, true, 'mainnet'), { snapshotBlock: 100 });
    });
});
