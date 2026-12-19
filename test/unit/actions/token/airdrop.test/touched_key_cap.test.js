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
// AIRDROP recipients counted against the touched-key cap across every leg, before any leg
// is recorded. Part of the AIRDROP suite; see ../airdrop.test.js.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const { createBaseData, createTokenInfo } = require('../../../../fixtures/mocks');
const gateRegistry = require('../../../../../src/consensus/gate_registry');
const { freshAirdrop } = require('./helpers/airdrop_fixtures.js');

const LIMIT = 'touched_key_cap_activation.MAX_TOUCHED_KEYS_PER_TX';
const CAPPED = { network: 'testnet', height: 200000 };
const UNCAPPED = [
    { network: 'mainnet', height: 981500 },
    { network: 'testnet', height: 5418100 },
];
const LARGE_COUNTS = [1001, 8000, 20000];

function members(count){
    return Array.from({ length: count }, (_, i) => 'member' + i);
}

// Record every ledger write as it is made, arguments less the block height, since the handler
// passes one shared object that later legs overwrite
function recordWrites(db){
    const log = [];
    const noHeight = (key, value) => (key === 'BLOCK_INDEX' ? undefined : value);
    for(const name of Object.keys(db)){
        if(!/^(create|update|insert|credit|debit|add)/.test(name) || typeof db[name].getCalls !== 'function') continue;
        const answer = db[name].defaultBehavior ? db[name].defaultBehavior.returnValue : undefined;
        db[name].callsFake((...args) => { log.push([name, JSON.stringify(args, noHeight)]); return Promise.resolve(answer); });
    }
    return log;
}

// One AIRDROP of `legs` legs, each paying one `ticks[i]` (default TEST) to every member of
// address LIST 99. Any TICK other than TEST is unknown.
async function run(memberCount, { legs = 1, network = 'regtest', height = 100, ticks = [] } = {}){
    const { indexer, handler } = freshAirdrop();
    indexer.config.NETWORK = network;
    indexer.config.COIN = 'BTC';
    const db = indexer.indexerDb;
    db.getTokenInfo.resolves(null);
    db.getTokenInfo.withArgs('TEST').resolves(createTokenInfo({ TICK: 'TEST', TICK_ID: 1, DECIMALS: 0 }));
    db.getAddressBalances.resolves({ 1: '100000', 2: '100000' });
    db.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
    db.getListType.resolves(2);
    db.getList.resolves(members(memberCount));
    db.isActionAllowed.resolves(true);
    const log = recordWrites(db);
    const params = ['1', '99'];
    for(let i = 0; i < legs; i++) params.push(ticks[i] || 'TEST', '1');
    params.push(null);
    const data = createBaseData({ ACTION: 'AIRDROP', FORMAT: 1, BLOCK_INDEX: height });
    await handler.parse(params, data, null);
    return { db, data, writes: log, statuses: db.createAirdrop.getCalls().map((call) => call.args[0].STATUS) };
}

describe('AIRDROP touched-key cap @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('pays an AIRDROP that reaches exactly the cap', async function () {
        const { data, statuses } = await run(gateRegistry.get(LIMIT), CAPPED);
        assert.strictEqual(data.STATUS, 'valid');
        assert.deepStrictEqual(statuses, ['valid']);
    });

    it('refuses the whole AIRDROP once its legs together reach past the cap', async function () {
        const half = gateRegistry.get(LIMIT) / 2 + 1;
        const { data, statuses, writes } = await run(half, { legs: 2, ...CAPPED });
        assert.strictEqual(data.STATUS, 'invalid: AIRDROP (too many recipients)');
        assert.deepStrictEqual(statuses, ['invalid: AIRDROP (too many recipients)']);
        const names = writes.map(([name]) => name);
        assert.strictEqual(names.filter((name) => name === 'createAirdrop').length, 1);
        assert.deepStrictEqual(names.filter((name) => /^create(Credit|Debit)$/.test(name)), []);
    });

    it('pays the same two legs below the testnet activation', async function () {
        const half = gateRegistry.get(LIMIT) / 2 + 1;
        const { data, statuses } = await run(half, { legs: 2, network: 'testnet', height: 166099 });
        assert.strictEqual(data.STATUS, 'valid');
        assert.deepStrictEqual(statuses, ['valid', 'valid']);
    });

    for(const venue of UNCAPPED){
        for(const count of LARGE_COUNTS){
            it('applies ' + count + ' recipients on uncapped ' + venue.network, async function () {
                const { db, data, statuses } = await run(count, venue);
                assert.strictEqual(data.STATUS, 'valid');
                assert.deepStrictEqual(statuses, ['valid']);
                assert.strictEqual(db.createCredit.callCount, count + 1);
            });
        }
    }

    it('records an under-cap AIRDROP with a refused leg the same above and below the activation', async function () {
        const shape = { legs: 3, ticks: ['TEST', 'NOPE', 'TEST'] };
        const above = await run(40, { ...shape, ...CAPPED });
        const below = await run(40, { ...shape, network: 'testnet', height: 166099 });
        const legs = above.writes.filter(([name]) => name === 'createAirdrop').map(([, args]) => JSON.parse(args)[0].STATUS);
        assert.deepStrictEqual(legs, ['valid', 'invalid: TICK (unknown)', 'valid']);
        assert.ok(above.writes.length > 40, 'the run records its ledger writes');
        assert.deepStrictEqual(above.writes, below.writes);
        assert.strictEqual(above.data.STATUS, below.data.STATUS);
    });
});
