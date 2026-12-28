'use strict';

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const Utility = require('../../../src/utility.js');
const Database = require('../../../src/db/index.js');
const Vote = require('../../../src/actions/vote/index.js');
const bindingCallback = require('../../../src/actions/vote/binding_callback.js');
const contractWork = require('../../../src/consensus/contract_work_limit.js');
const { getLogger } = require('../../../src/observability/index.js');
const { getTestConfig } = require('../../fixtures/config.js');
const { createBaseData } = require('../../fixtures/mocks.js');
const { freshVote } = require('../actions/stake/vote_invariants.test/helpers/vote_fixtures.js');

function sweepFixture(){
    const config = getTestConfig();
    config.COIN = 'DOGE';
    config.NETWORK = 'regtest';
    const util = new Utility(config);
    const db = {
        _contractWorkUnits: 10000000,
        getDuePolls: sinon.stub().resolves([]),
        getArmedPolls: sinon.stub().resolves([]),
        getPollTallyInputWatermarks: sinon.stub().resolves(new Map()),
        getPollTally: sinon.stub(),
        pollTallyWatermarkMatches: sinon.stub().returns(false),
        setPollTallyWatermark: sinon.stub(),
        clearPollTallyWatermarkEntry: sinon.stub(),
    };
    const actions = {
        processAction: sinon.stub().resolves(),
        actionVote: { processDueCallbacks: sinon.stub().resolves() },
    };
    return { config, util, db, actions };
}

describe('callback-free poll finalization @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('finalizes 1,000 early decisions in their crossing block without contract work', async function(){
        sinon.stub(getLogger(), 'info');
        const f = sweepFixture();
        const polls = Array.from({ length: 1000 }, (_, i) => ({
            action_index: i + 1,
            tick_id: 7,
            weight_mode: 'time_weighted',
            decide_threshold: '0.5',
        }));
        f.db.getArmedPolls.resolves(polls);
        f.db.setPollCallbackIndex = sinon.stub().resolves();
        const vote = { config: f.config, util: f.util, indexerDb: f.db };
        f.actions.processAction.callsFake(async (name, params, data) => {
            await bindingCallback.completeSuppressedCallback.call(vote, {
                action_index: data.POLL_REF,
                callback_contract_index: 5,
            }, data);
        });
        f.db.getPollTally.resolves({
            options: [{ weight: '60' }],
            supply: '100',
            quorum_met: true,
            min_voters_met: true,
        });

        await f.util.processVoteFinalizations(f.actions, f.db, 50, 1700000050);

        assert.strictEqual(f.actions.processAction.callCount, 1000);
        assert.ok(f.actions.processAction.args.every(call =>
            call[2].BLOCK_INDEX === 50 && call[2].DECIDED_EARLY === 1));
        assert.strictEqual(f.db.setPollCallbackIndex.callCount, 1000);
        assert.ok(f.db.setPollCallbackIndex.args.every(call => call[1] === 0));
        assert.strictEqual(f.db._contractWorkUnits, 10000000);
    });

    it('finalizes a due poll behind 1,000 others in the same block', async function(){
        const f = sweepFixture();
        const cheap = Array.from({ length: 1000 }, (_, i) => ({
            action_index: i + 1,
            end_block: 60,
        }));
        const honest = { action_index: 1001, end_block: 60 };
        f.db.getDuePolls.resolves([...cheap, honest]);

        await f.util.processVoteFinalizations(f.actions, f.db, 60, 1700000060);

        assert.strictEqual(f.actions.processAction.callCount, 1001);
        assert.strictEqual(f.actions.processAction.lastCall.args[2].POLL_REF, honest.action_index);
        assert.strictEqual(f.actions.processAction.lastCall.args[2].BLOCK_INDEX, 60);
        assert.strictEqual(f.db.getDuePolls.firstCall.args.length, 1, 'no shared slice argument');
    });
});

describe('legacy poll callback closure @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('records the result, resolves the deposit and stamps callback suppression', async function(){
        const { indexer, handler, executeStub } = freshVote({ contractWorkActive: true });
        const poll = {
            action_index: 100,
            poll_status: 'open',
            deposit_amount: '5',
            gas_escrow: '2',
            deposit_resolved: null,
            deposit_address_id: 7,
            callback_contract_index: 5,
            callback_method: 'onResult',
            callback_on: 'always',
            callback_delay_blocks: 10,
        };
        const result = {
            poll_status: 'finalized', winning_option: 0, total_counted_weight: '10',
            total_voters: 1, quorum_met: true, min_voters_met: true,
        };
        indexer.indexerDb.getPoll = sinon.stub().resolves(poll);
        indexer.indexerDb.finalizePoll = sinon.stub().resolves(result);
        indexer.indexerDb.createActionIndex = sinon.stub().resolves(200);
        const settleDeposit = sinon.stub(handler, 'settleDeposit').resolves();
        const data = createBaseData({
            ACTION: 'VOTE', FORMAT: 2, BLOCK_INDEX: 1, BLOCK_TIME: 1000,
            POLL_REF: 100, EFFECTIVE_CLOSE_BLOCK: 1, IS_SYNTHETIC: true,
        });

        await handler.parseFinalize(data, null);

        sinon.assert.calledOnce(indexer.indexerDb.finalizePoll);
        sinon.assert.calledOnceWithExactly(settleDeposit, poll, data, 'finalized');
        sinon.assert.calledOnceWithExactly(indexer.indexerDb.setPollCallbackIndex,
            100, bindingCallback.SUPPRESSED_CALLBACK_INDEX);
        sinon.assert.notCalled(executeStub.parse);
        assert.strictEqual(data.STATUS, 'valid');
    });

    it('suppresses a due legacy callback identically after restart or rollback replay', async function(){
        sinon.stub(contractWork, 'active').returns(true);
        const poll = {
            action_index: 7, callback_contract_index: 5,
            poll_status: 'finalized', winning_option: 0, total_weight: '10',
            total_voters: 1, quorum_met: 1, min_voters_met: 1,
            finalized_action_index: 20,
        };
        const db = {
            getDueCallbackPolls: sinon.stub().resolves([poll]),
            setPollCallbackIndex: sinon.stub().resolves(),
        };
        const vote = {
            config: getTestConfig(), util: new Utility(), indexerDb: db,
            injectCallbackExecute: sinon.stub().resolves(30),
        };

        await Vote.prototype.processDueCallbacks.call(vote, 80, 1000);
        await Vote.prototype.processDueCallbacks.call(vote, 80, 1000);

        assert.deepStrictEqual(db.setPollCallbackIndex.args.map(call => call[1]), [0, 0]);
        sinon.assert.notCalled(vote.injectCallbackExecute);
        assert.ok(db.getDueCallbackPolls.alwaysCalledWithExactly(80));
        contractWork.active.returns(false);
        await Vote.prototype.processDueCallbacks.call(vote, 79, 999);
        sinon.assert.calledOnce(vote.injectCallbackExecute);
        sinon.assert.calledWithExactly(db.setPollCallbackIndex, 7, 30);
    });
});

describe('poll queries remain unsliced @regression @tier1', function(){
    it('uses the baseline all-due and exact-due queries', async function(){
        const doQuery = sinon.stub().resolves([]);
        const db = { doQuery };
        await Database.prototype.getDuePolls.call(db, 20, 2);
        assert.match(doQuery.firstCall.args[0], /end_block <= \?/);
        assert.doesNotMatch(doQuery.firstCall.args[0], /LIMIT \?/);
        assert.deepStrictEqual(doQuery.firstCall.args[1], [20]);

        doQuery.resetHistory();
        await Database.prototype.getDueCallbackPolls.call(db, 20, 2);
        assert.match(doQuery.firstCall.args[0], /callback_due_block = \?/);
        assert.doesNotMatch(doQuery.firstCall.args[0], /callback_due_block <= \?/);
        assert.doesNotMatch(doQuery.firstCall.args[0], /LIMIT \?/);
        assert.deepStrictEqual(doQuery.firstCall.args[1], [20]);
    });
});
