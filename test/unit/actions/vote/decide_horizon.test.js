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
 *
 * vote_decide_horizon_activation: from it a VOTE v0 poll carrying DECIDE_THRESHOLD ends at
 * most MAX_DECIDE_POLL_BLOCKS after its creation block, on every route that creates a poll.
 * Below it, and on a poll with no DECIDE_THRESHOLD, END_BLOCK has no upper rule here.
 */

process.env.INDEXER_COIN    = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon  = require('sinon');

const { createBaseData } = require('../../../fixtures/mocks');
const { stubGate } = require('../../../helpers/gate_modules.js');
const { freshVote } = require('../stake/vote_invariants.test/helpers/vote_fixtures.js');
const { createBatchHarness } = require('../token/batch.test/helpers/batch_harness.js');
const { buildExecute, executeData } = require('../execute.test/helpers/fixture.js');
const Vote = require('../../../../src/actions/vote/index.js');

const KEY    = 'vote_decide_horizon_activation.VOTE_DECIDE_HORIZON_ACTIVATION';
const BLOCK  = 100;
const LIMITS = { BTC: 12960, LTC: 51840, DOGE: 129600 };
const PUBLIC_GATES = {
    mainnet: { BTC: 982200, LTC: 3238700, DOGE: 6519700 },
    testnet: { BTC: 168720, LTC: 5175540, DOGE: 68215100 },
};
const LAST   = BLOCK + LIMITS.BTC;
const verdict = (coin) => 'invalid: END_BLOCK (more than ' + LIMITS[coin] + ' blocks ahead with DECIDE_THRESHOLD)';

afterEach(function () { sinon.restore(); });

function armDb(db) {
    db.getTokenInfo.resolves({ TICK: 'TEST', TICK_ID: 1, DECIMALS: 8, SUPPLY: '1000' });
    db.createTicker.resolves(1);
    db.getAddressBalances.resolves({ 1: '1000000' });
    db.createPoll = sinon.stub().resolves();
}

// VERSION|TICK|END_BLOCK|OPTIONS|MAX_SELECTIONS|TALLY_MODE|WEIGHT_MODE|QUORUM|MIN_VOTERS|
// MIN_VOTE_BALANCE|DECIDE_THRESHOLD
function voteParams(endBlock, decide = '0.5', options = 'yes,no') {
    return ['0', 'TEST', String(endBlock), options, '', '', '', '', '', '', decide];
}

async function runCreate(params, { coin = 'BTC', network = 'regtest', block = BLOCK } = {}) {
    const { indexer, handler } = freshVote();
    armDb(indexer.indexerDb);
    handler.config = Object.assign({}, handler.config, { COIN: coin, NETWORK: network });
    const data = createBaseData({ ACTION: 'VOTE', FORMAT: 0, BLOCK_INDEX: block, ACTION_INDEX: 50, SOURCE: 'creatorAddr' });
    await handler.parse(params, data, null);
    return { status: data.STATUS, write: indexer.indexerDb.createPoll.firstCall.args };
}

describe('VOTE v0 early-close horizon, per chain @regression @tier1', function () {
    for (const coin of Object.keys(LIMITS)) {
        it(coin + ' accepts an END_BLOCK exactly the maximum ahead', async function () {
            const { status, write } = await runCreate(voteParams(BLOCK + LIMITS[coin]), { coin });
            assert.strictEqual(status, 'valid');
            assert.strictEqual(write[1], undefined);
        });

        it(coin + ' refuses an END_BLOCK one block past the maximum and stores an inert poll', async function () {
            const { status, write } = await runCreate(voteParams(BLOCK + LIMITS[coin] + 1), { coin });
            assert.strictEqual(status, verdict(coin));
            assert.deepStrictEqual(write[1], { inert: true });
        });

        it(coin + ' leaves a poll with no DECIDE_THRESHOLD unlimited', async function () {
            const { status } = await runCreate(voteParams(BLOCK + LIMITS[coin] * 1000, ''), { coin });
            assert.strictEqual(status, 'valid');
        });
    }
});

describe('VOTE v0 early-close horizon, both sides of the gate @regression @tier1', function () {
    it('judges the create at its own block: open one block below the gate, limited at it', async function () {
        stubGate(sinon, KEY).callsFake((key, network, coin, height) => height >= 500);
        const far = voteParams(500 + LIMITS.BTC + 1);
        assert.strictEqual((await runCreate(far, { block: 499 })).status, 'valid');
        assert.strictEqual((await runCreate(far, { block: 500 })).status, verdict('BTC'));
    });

    for (const network of ['mainnet', 'testnet']) {
        for (const coin of Object.keys(LIMITS)) {
            it(coin + ' ' + network + ' accepts below the v1.0.13 gate and refuses at it', async function () {
                const gate = PUBLIC_GATES[network][coin];
                const params = voteParams(gate + LIMITS[coin] + 1);
                const below = await runCreate(params, { coin, network, block: gate - 1 });
                assert.strictEqual(below.status, 'valid');
                assert.strictEqual(below.write[0].END_BLOCK, params[2]);
                assert.strictEqual(below.write[0].DECIDE_THRESHOLD, '0.5');
                assert.strictEqual((await runCreate(params, { coin, network, block: gate })).status,
                    verdict(coin));
            });
        }
    }
});

describe('VOTE v0 early-close horizon, value and precedence @regression @tier1', function () {
    const cases = [
        ['a fraction the column rounds down to the maximum', voteParams(LAST + '.4'), 'valid'],
        ['a fraction the column rounds up past the maximum', voteParams(LAST + '.5'), verdict('BTC')],
        ['an exponent spelling parseInt reads as 2, which is not a future block', voteParams('2e4'), 'invalid: END_BLOCK (must be a future block)'],
        ['a hexadecimal END_BLOCK keeps its format verdict', voteParams('0x7fffffff'), 'invalid: END_BLOCK (format)'],
        ['a past END_BLOCK keeps its verdict', voteParams('99'), 'invalid: END_BLOCK (must be a future block)'],
        ['an earlier OPTIONS refusal keeps its verdict', voteParams(LAST + 1, '0.5', 'only'), 'invalid: OPTIONS (need at least 2)'],
        ['a bad DECIDE_THRESHOLD keeps its verdict', voteParams(LAST + 1, '2'), 'invalid: DECIDE_THRESHOLD (fraction 0-1)'],
    ];
    for (const [label, params, expected] of cases) {
        it(label, async function () {
            assert.strictEqual((await runCreate(params)).status, expected);
        });
    }

    it('throws rather than reading a chain with no limit as unlimited', async function () {
        stubGate(sinon, KEY, true);
        await assert.rejects(runCreate(voteParams(200), { coin: 'XYZ' }), /MAX_DECIDE_POLL_BLOCKS has no limit for XYZ/);
    });
});

// Record the status each create stores, at the moment it stores it.
function recordStatuses(db) {
    const statuses = [];
    db.createPoll = sinon.stub().callsFake(async (data) => { statuses.push(data.STATUS); });
    return statuses;
}

describe('VOTE v0 early-close horizon, every creation route @regression @tier1', function () {
    it('limits a poll a contract emits, whose endBlock arrives as a number', async function () {
        const { indexer, actionsCtx, handler } = buildExecute();
        armDb(indexer.indexerDb);
        actionsCtx.actionVote = new Vote(actionsCtx);
        const statuses = recordStatuses(indexer.indexerDb);
        const emit = (endBlock) => handler.processEmission({ action: 'VOTE',
            params: { version: 0, tick: 'TEST', endBlock, options: 'yes,no', decideThreshold: '0.5' } },
        executeData({ BLOCK_INDEX: BLOCK }), 0);
        await emit(LAST);
        await assert.rejects(emit(LAST + 1), /more than 12960 blocks ahead/);
        assert.deepStrictEqual(statuses, ['valid', verdict('BTC')]);
    });

    it('limits a poll created inside a BATCH and leaves its neighbours alone', async function () {
        const { indexer, actionsCtx, handler } = createBatchHarness();
        armDb(indexer.indexerDb);
        const statuses = recordStatuses(indexer.indexerDb);
        const vote = new Vote(actionsCtx);
        actionsCtx.processAction = (action, params, data, error) => vote.parse(params, data, error);
        const commands = [LAST, LAST + 1, LAST].map((end) => 'VOTE|' + voteParams(end).join('|'));
        const data = createBaseData({ ACTION: 'BATCH', FORMAT: 0, BLOCK_INDEX: BLOCK, ACTION_INDEX: 50,
            SOURCE: 'creatorAddr', TX_DATA: 'BATCH|0|' + commands.join(';') });
        await handler.parse(['0'], data, null);
        assert.deepStrictEqual(statuses, ['valid', verdict('BTC'), 'valid']);
    });
});
