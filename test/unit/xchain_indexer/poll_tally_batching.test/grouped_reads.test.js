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
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const { getTestConfig } = require('../../../fixtures/config');
const Utility = require('../../../../src/utility');
const Database = require('../../../../src/db');

function makeDb(){
    const config = getTestConfig();
    const util = new Utility();
    sinon.stub(util, 'logError');
    return { db: new Database('127.0.0.1', 3306, 'xchain_btc_regtest', 'u', 'p', { config, util }), util };
}

function openTally(){
    return { options: [{ weight: '1' }], supply: '100', quorum_met: true, min_voters_met: true };
}

describe('early-decide grouped reads @regression @tier1', function () {
    afterEach(() => sinon.restore());

    for(const pollCount of [5, 50]){
        it('uses one grouped watermark read for ' + pollCount + ' same-token polls', async function () {
            const { db, util } = makeDb();
            const polls = Array.from({ length: pollCount }, (_, i) => ({
                action_index: 1000 + i, tick_id: 7, weight_mode: 'balance', decide_threshold: '0.9',
            }));
            sinon.stub(db, 'getDuePolls').resolves([]);
            sinon.stub(db, 'getArmedPolls').resolves(polls);
            const grouped = sinon.stub(db, 'getPollTallyInputWatermarks').callsFake(async selected =>
                new Map(selected.map(p => [String(p.action_index), '1:2:3'])));
            sinon.stub(db, 'getPollTally').resolves(openTally());
            const actions = { processAction: sinon.stub().resolves(), actionVote: { processDueCallbacks: sinon.stub().resolves() } };

            await util.processVoteFinalizations(actions, db, 100, 1700000000);

            assert.strictEqual(grouped.callCount, 1);
            assert.strictEqual(grouped.firstCall.args[0].length, pollCount);
        });
    }

});

describe('early-decide shared-input invalidation @regression @tier1', function () {
    afterEach(() => sinon.restore());

    it('refreshes grouped inputs and holder snapshots after an early-close write', async function () {
        const { db, util } = makeDb();
        const polls = [1, 2].map(action_index => ({
            action_index, tick_id: 7, weight_mode: 'balance', decide_threshold: '0.5',
        }));
        sinon.stub(db, 'getDuePolls').resolves([]);
        sinon.stub(db, 'getArmedPolls').resolves(polls);
        const grouped = sinon.stub(db, 'getPollTallyInputWatermarks').callsFake(async selected =>
            new Map(selected.map(p => [String(p.action_index), p.action_index === 2 ? '1:0:9' : '1:0:8'])));
        const holderCacheStates = [];
        const tallies = sinon.stub(db, 'getPollTally').callsFake(async (pollIndex, block, shared) => {
            holderCacheStates.push(shared.holders.has('sentinel'));
            if(pollIndex === 1) shared.holders.set('sentinel', { alice: '1' });
            return pollIndex === 1
                ? { options: [{ weight: '60' }], supply: '100', quorum_met: true, min_voters_met: true }
                : openTally();
        });
        const actions = { processAction: sinon.stub().resolves(), actionVote: { processDueCallbacks: sinon.stub().resolves() } };

        await util.processVoteFinalizations(actions, db, 100, 1700000000);

        assert.strictEqual(grouped.callCount, 2);
        assert.deepStrictEqual(grouped.secondCall.args[0].map(p => p.action_index), [2]);
        assert.deepStrictEqual(holderCacheStates, [false, false]);
    });
});

describe('poll tally shared holders @regression @tier1', function () {
    afterEach(() => sinon.restore());

    it('shares the close-block holder total between tallies on the same token', async function () {
        const { db } = makeDb();
        sinon.stub(db, 'getPoll').callsFake(async pollIndex => ({
            action_index: pollIndex, block_index: 10, tick_id: 7, end_block: 200,
            options: '["yes"]', tally_mode: 'approval', weight_mode: 'balance',
            quorum: null, min_voters: null, min_vote_balance: null,
        }));
        sinon.stub(db, 'getTicker').resolves('TKN');
        const holders = sinon.stub(db, 'getHolders').resolves({ alice: '10' });
        sinon.stub(db, 'getActiveDelegations').resolves({});
        sinon.stub(db, 'getLatestBlockIndex').resolves(100);
        sinon.stub(db, 'doQuery').resolves([]);
        const shared = { holders: new Map() };

        const first = await db.getPollTally(1, 100, shared);
        const second = await db.getPollTally(2, 100, shared);

        assert.strictEqual(holders.callCount, 1);
        assert.deepStrictEqual(second.supply, first.supply);
    });
});
