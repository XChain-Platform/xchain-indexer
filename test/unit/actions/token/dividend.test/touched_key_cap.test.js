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
// DIVIDEND recipients counted against the touched-key cap. Part of the Dividend suite;
// see ../dividend.test.js.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const { createBaseData, createTokenInfo } = require('../../../../fixtures/mocks');
const gateRegistry = require('../../../../../src/consensus/gate_registry');
const { SOURCE, useDividendHarness } = require('./helpers/dividend_harness.js');

const LIMIT = 'touched_key_cap_activation.MAX_TOUCHED_KEYS_PER_TX';
const CAPPED = { network: 'testnet', height: 200000 };
const UNCAPPED = [
    { network: 'mainnet', height: 981500 },
    { network: 'testnet', height: 5418100 },
];
const LARGE_COUNTS = [1001, 8000, 20000];

let indexer, handler;
const bind = (h) => { ({ indexer, handler } = h); };

function holders(count){
    const out = {};
    for(let i = 0; i < count; i++) out['holder' + i] = '10';
    return out;
}

// One DIVIDEND paying one DIVTOK per TEST unit to `count` holders.
async function run(count, { network = 'regtest', height = 100 } = {}){
    indexer.config.NETWORK = network;
    indexer.config.COIN = 'BTC';
    const db = indexer.indexerDb;
    db.getTokenInfo.withArgs('TEST').resolves(createTokenInfo({ TICK: 'TEST', TICK_ID: 1, DECIMALS: 0 }));
    db.getTokenInfo.withArgs('DIVTOK').resolves(
        createTokenInfo({ TICK: 'DIVTOK', TICK_ID: 2, DECIMALS: 0, ALLOW_LIST: null, BLOCK_LIST: null }));
    db.getAddressBalances.resolves({ 1: '1000000000000000000000000000000', 2: '1000000000000000000000000000000' });
    db.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
    db.getHolders.resolves(holders(count));
    db.getList.resolves([]);
    db.isActionAllowed.resolves(true);
    const data = createBaseData({ ACTION: 'DIVIDEND', FORMAT: 0, SOURCE, BLOCK_INDEX: height });
    await handler.parse(['0', 'TEST', 'DIVTOK', '1', null], data, null);
    return { db, data, record: db.createDividend.firstCall.args[0] };
}

describe('DIVIDEND touched-key cap @regression @tier1', function () {
    useDividendHarness(bind);

    it('pays a DIVIDEND to exactly the cap', async function () {
        const { data } = await run(gateRegistry.get(LIMIT), CAPPED);
        assert.strictEqual(data.STATUS, 'valid');
    });

    it('refuses a DIVIDEND one recipient over the cap with no debit', async function () {
        const { data, record } = await run(gateRegistry.get(LIMIT) + 1, CAPPED);
        assert.strictEqual(data.STATUS, 'invalid: DIVIDEND (too many recipients)');
        assert.strictEqual(Number(record.DEBIT), 0);
    });

    it('pays the same DIVIDEND below the testnet activation', async function () {
        const { data } = await run(gateRegistry.get(LIMIT) + 1, { network: 'testnet', height: 166099 });
        assert.strictEqual(data.STATUS, 'valid');
    });

    for(const venue of UNCAPPED){
        for(const count of LARGE_COUNTS){
            it('applies ' + count + ' recipients on uncapped ' + venue.network, async function () {
                const { db, data, record } = await run(count, venue);
                assert.strictEqual(data.STATUS, 'valid');
                assert.ok(Number(record.DEBIT) > 0);
                assert.strictEqual(db.createCredit.callCount, count + 1);
            });
        }
    }
});
