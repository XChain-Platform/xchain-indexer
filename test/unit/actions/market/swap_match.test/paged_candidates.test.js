'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createMockIndexer, createBaseData, createTokenInfo } = require('../../../../fixtures/mocks');
const { stubGate } = require('../../../../helpers/gate_modules.js');
const SwapMatch = require('../../../../../src/actions/swap_match/index.js');
const contractWork = require('../../../../../src/consensus/contract_work_limit.js');

const SAME_TOKEN = 'same_token_offer_refusal_activation.SAME_TOKEN_OFFER_REFUSAL_ACTIVATION';
const OWNERSHIP_HOLDER = 'ownership_escrow_holder_activation.OWNERSHIP_ESCROW_HOLDER_ACTIVATION';

function offer(actionIndex){
    return {
        ACTION_INDEX: actionIndex,
        SOURCE: `maker-${actionIndex}`,
        SWAP_STATUS: 'open',
        GIVE_COIN: 'BTC', GIVE_TICK: 'GET', GIVE_AMOUNT: '5', GIVE_OWNERSHIP: 0,
        GET_COIN: 'BTC', GET_TICK: 'GIVE', GET_AMOUNT: '10', GET_OWNERSHIP: 0,
        GET_ADDRESS: `maker-${actionIndex}`,
        ALLOW_LIST: null, BLOCK_LIST: null,
    };
}

describe('SWAP match bounded candidate pages @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('continues after a full rejected page and stops after the first admitted offer', async function(){
        const indexer = createMockIndexer();
        const actions = {
            config: indexer.config,
            util: indexer.util,
            mapper: indexer.mapper,
            decoderDb: indexer.decoderDb,
            indexerDb: indexer.indexerDb,
        };
        const handler = new SwapMatch(actions);
        const origin = {
            ACTION_INDEX: 10, SOURCE: 'taker', SWAP_STATUS: 'open',
            GIVE_COIN: 'BTC', GIVE_TICK: 'GIVE', GIVE_AMOUNT: '10', GIVE_OWNERSHIP: 0,
            GET_COIN: 'BTC', GET_TICK: 'GET', GET_AMOUNT: '5', GET_OWNERSHIP: 0,
            GET_ADDRESS: 'taker', ALLOW_LIST: null, BLOCK_LIST: null,
        };
        const first = Array.from({ length: 128 }, (_, i) => offer(1000 + i));
        const winner = offer(2000);
        indexer.indexerDb.getSwapInfo.resolves(origin);
        indexer.indexerDb.findSwapMatches.onCall(0).resolves(first);
        indexer.indexerDb.findSwapMatches.onCall(1).resolves([winner]);
        sinon.stub(handler, 'findSwapMatch').onCall(0).resolves(false).onCall(1).resolves(winner);
        const settle = sinon.stub(handler, 'settleSwapMatch').resolves();

        const data = createBaseData({ ACTION: 'SWAP_MATCH', ACTION_INDEX: 10, BLOCK_INDEX: 200 });
        await handler.parse(null, data, null);

        assert.strictEqual(indexer.indexerDb.findSwapMatches.callCount, 2);
        assert.strictEqual(indexer.indexerDb.findSwapMatches.secondCall.args[1], 1127);
        assert.strictEqual(indexer.indexerDb.findSwapMatches.secondCall.args[2], 128);
        sinon.assert.calledOnceWithExactly(settle, data, origin, winner);
    });

    it('charges a contract-emitted SWAP once before settlement', async function(){
        const indexer = createMockIndexer();
        const actions = {
            config: indexer.config,
            util: indexer.util,
            mapper: indexer.mapper,
            decoderDb: indexer.decoderDb,
            indexerDb: indexer.indexerDb,
        };
        const handler = new SwapMatch(actions);
        const origin = offer(10);
        origin.GIVE_TICK = 'GIVE';
        origin.GET_TICK = 'GET';
        origin.GIVE_AMOUNT = '10';
        origin.GET_AMOUNT = '5';
        const winner = offer(20);
        indexer.indexerDb.getSwapInfo.resolves(origin);
        indexer.indexerDb.findSwapMatches.resolves([winner]);
        sinon.stub(handler, 'findSwapMatch').resolves(winner);
        const settle = sinon.stub(handler, 'settleSwapMatch').callsFake(async data => {
            assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units,
                100 + contractWork.ORDER_MATCH_UNITS + contractWork.ORDER_READ_UNITS);
        });
        const data = createBaseData({
            ACTION: 'SWAP_MATCH', ACTION_INDEX: 10, BLOCK_INDEX: 200,
            IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: 100 },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });

        await handler.parse(null, data, null);

        sinon.assert.calledOnce(settle);
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units,
            100 + contractWork.ORDER_MATCH_UNITS + contractWork.ORDER_READ_UNITS);
        assert.strictEqual(data.EMISSION_LIMIT_LEDGER.workUnits,
            contractWork.ORDER_MATCH_UNITS + contractWork.ORDER_READ_UNITS);
    });

    it('reserves a page before reading it and refunds unread rows', async function(){
        const indexer = createMockIndexer();
        const handler = new SwapMatch({
            config: indexer.config, util: indexer.util, mapper: indexer.mapper,
            decoderDb: indexer.decoderDb, indexerDb: indexer.indexerDb,
        });
        const origin = offer(10);
        origin.GIVE_TICK = 'GIVE';
        origin.GET_TICK = 'GET';
        origin.GIVE_AMOUNT = '10';
        origin.GET_AMOUNT = '5';
        indexer.indexerDb.getSwapInfo.resolves(origin);
        indexer.indexerDb.findSwapMatches.callsFake(async (_data, _cursor, limit) => {
            assert.strictEqual(limit, 128);
            assert.strictEqual(payload.CONTRACT_CALL_WORK_LEDGER.units,
                100 + 128 * contractWork.ORDER_READ_UNITS);
            return [];
        });
        const payload = createBaseData({
            ACTION: 'SWAP_MATCH', ACTION_INDEX: 10, BLOCK_INDEX: 200,
            IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: 100 },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });

        await handler.parse(null, payload, null);

        assert.strictEqual(payload.CONTRACT_CALL_WORK_LEDGER.units, 100);
        assert.strictEqual(payload.EMISSION_LIMIT_LEDGER.workUnits, 0);
    });

    it('shrinks a contract page to affordable rows and refuses before another query', async function(){
        const indexer = createMockIndexer();
        const handler = new SwapMatch({
            config: indexer.config, util: indexer.util, mapper: indexer.mapper,
            decoderDb: indexer.decoderDb, indexerDb: indexer.indexerDb,
        });
        const origin = offer(10);
        origin.GIVE_TICK = 'GIVE';
        origin.GET_TICK = 'GET';
        origin.GIVE_AMOUNT = '10';
        origin.GET_AMOUNT = '5';
        indexer.indexerDb.getSwapInfo.resolves(origin);
        indexer.indexerDb.findSwapMatches.resolves([offer(20), offer(21)]);
        sinon.stub(handler, 'findSwapMatch').resolves(false);
        const payload = createBaseData({
            ACTION: 'SWAP_MATCH', ACTION_INDEX: 10, BLOCK_INDEX: 200,
            IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: {
                units: contractWork.MAX_CALL_WORK_UNITS - 2 * contractWork.ORDER_READ_UNITS,
            },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });

        await assert.rejects(() => handler.parse(null, payload, null),
            /contract work: call limit exceeded/);

        sinon.assert.calledOnce(indexer.indexerDb.findSwapMatches);
        assert.strictEqual(indexer.indexerDb.findSwapMatches.firstCall.args[2], 2);
    });

    it('refuses a same-token origin before reading or charging a candidate page', async function(){
        stubGate(sinon, SAME_TOKEN, true);
        const indexer = createMockIndexer();
        const handler = new SwapMatch({
            config: indexer.config, util: indexer.util, mapper: indexer.mapper,
            decoderDb: indexer.decoderDb, indexerDb: indexer.indexerDb,
        });
        const origin = offer(10);
        origin.GIVE_TICK = 'TOKEN';
        origin.GET_TICK = 'TOKEN_ALIAS';
        indexer.indexerDb.getSwapInfo.resolves(origin);
        indexer.indexerDb.getTokenInfo.callsFake(async tick => createTokenInfo({
            TICK: tick, TICK_ID: 7, ALLOW_LIST: null, BLOCK_LIST: null,
        }));
        const payload = createBaseData({
            ACTION: 'SWAP_MATCH', ACTION_INDEX: 10, BLOCK_INDEX: 200,
            IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: 100 },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });

        await handler.parse(null, payload, null);

        sinon.assert.notCalled(indexer.indexerDb.findSwapMatches);
        assert.strictEqual(payload.CONTRACT_CALL_WORK_LEDGER.units, 100);
        assert.strictEqual(payload.EMISSION_LIMIT_LEDGER.workUnits, 0);
    });

    it('checks a missing origin ownership escrow once before reading any page', async function(){
        stubGate(sinon, OWNERSHIP_HOLDER, true);
        const indexer = createMockIndexer();
        const handler = new SwapMatch({
            config: indexer.config, util: indexer.util, mapper: indexer.mapper,
            decoderDb: indexer.decoderDb, indexerDb: indexer.indexerDb,
        });
        const origin = offer(10);
        origin.GIVE_TICK = 'OWN';
        origin.GIVE_OWNERSHIP = 1;
        origin.GET_TICK = 'PAY';
        indexer.indexerDb.getSwapInfo.resolves(origin);
        indexer.indexerDb.getTokenEscrow.resolves(9999);
        indexer.indexerDb.getTokenInfo.callsFake(async tick => createTokenInfo({
            TICK: tick, TICK_ID: tick === 'OWN' ? 7 : 8,
            OWNER: 'somebody-else', ALLOW_LIST: null, BLOCK_LIST: null,
        }));

        await handler.parse(null, createBaseData({
            ACTION: 'SWAP_MATCH', ACTION_INDEX: 10, BLOCK_INDEX: 200,
        }), null);

        sinon.assert.calledOnceWithExactly(indexer.indexerDb.getTokenEscrow, 'OWN');
        sinon.assert.notCalled(indexer.indexerDb.findSwapMatches);
    });
});
