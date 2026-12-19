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
// SWEEP items counted against the touched-key cap. Part of the SWEEP suite; see ../sweep.test.js.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData, createTokenInfo } = require('../../../../fixtures/mocks');
const gateRegistry = require('../../../../../src/consensus/gate_registry');
const { SOURCE, DESTINATION, makeSweepContext } = require('./helpers/sweep_context.js');

const LIMIT = 'touched_key_cap_activation.MAX_TOUCHED_KEYS_PER_TX';
const CAPPED = { network: 'testnet', height: 200000 };
const UNCAPPED = [
    { network: 'mainnet', height: 981500 },
    { network: 'testnet', height: 5418100 },
];
const LARGE_COUNTS = [1001, 8000, 20000];

function balances(count){
    const out = {};
    for(let i = 1; i <= count; i++) out[i] = '100000';
    return out;
}

// One SWEEP of `count` held balances and nothing else to DESTINATION.
async function run(count, { network = 'regtest', height = 100 } = {}){
    const { indexer, handler } = makeSweepContext();
    indexer.config.NETWORK = network;
    indexer.config.COIN = 'BTC';
    const db = indexer.indexerDb;
    db.getAddressBalances.resolves(balances(count));
    db.getTokenInfo.resolves(createTokenInfo({ TICK: indexer.config.GAS, TICK_ID: 1, DECIMALS: 8 }));
    db.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
    db.getAddressOwnerships.resolves([]);
    db.isActionAllowed.resolves(true);
    db.getTicker.callsFake(async (id) => 'T' + id);
    const settle = sinon.spy(handler, 'settleSweep');
    const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE, BLOCK_INDEX: height });
    await handler.parse(['0', DESTINATION, '1', '0'], data, null);
    return { db, data, settled: settle.callCount };
}

describe('SWEEP touched-key cap @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('sweeps exactly the cap of balances', async function () {
        const { data } = await run(gateRegistry.get(LIMIT), CAPPED);
        assert.strictEqual(data.STATUS, 'valid');
    });

    it('refuses a SWEEP one balance over the cap before any balance moves', async function () {
        const { data, settled } = await run(gateRegistry.get(LIMIT) + 1, CAPPED);
        assert.strictEqual(data.STATUS, 'invalid: SWEEP (too many legs)');
        assert.strictEqual(settled, 0);
    });

    it('sweeps the same balances below the testnet activation', async function () {
        const { data } = await run(gateRegistry.get(LIMIT) + 1, { network: 'testnet', height: 166099 });
        assert.strictEqual(data.STATUS, 'valid');
    });

    for(const venue of UNCAPPED){
        for(const count of LARGE_COUNTS){
            it('applies ' + count + ' balances on uncapped ' + venue.network, async function () {
                const { db, data, settled } = await run(count, venue);
                assert.strictEqual(data.STATUS, 'valid');
                assert.strictEqual(settled, 1);
                assert.ok(db.createCredit.callCount >= count);
            });
        }
    }
});
