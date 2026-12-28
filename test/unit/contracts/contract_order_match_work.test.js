'use strict';

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const contractWork = require('../../../src/consensus/contract_work_limit.js');
const OrderMatch = require('../../../src/actions/order_match/index.js');
const { createMockIndexer, createBaseData, createTokenInfo } = require('../../fixtures/mocks.js');
const {
    makeActionsCtx, makeOrderInfo, makeMatchInfo,
} = require('../actions/market/order_match.test/helpers/order_match_harness.js');

describe('contract ORDER match work @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('charges 15,000 units for each settled match after the first and fails before overflow', async function(){
        const indexer = createMockIndexer();
        const actions = makeActionsCtx(indexer);
        const matcher = new OrderMatch(actions);
        indexer.indexerDb.getTokenInfo.withArgs('RAREPEPE', sinon.match.any, sinon.match.any)
            .resolves(createTokenInfo({ TICK: 'RAREPEPE', TICK_ID: 10, ALLOW_LIST: null, BLOCK_LIST: null }));
        indexer.indexerDb.getTokenInfo.withArgs('PEPECASH', sinon.match.any, sinon.match.any)
            .resolves(createTokenInfo({ TICK: 'PEPECASH', TICK_ID: 20, ALLOW_LIST: null, BLOCK_LIST: null }));
        indexer.indexerDb.getOrderInfo.resolves(makeOrderInfo({
            GIVE_REMAINING: '30', GET_REMAINING: '300',
        }));
        indexer.indexerDb.findOrderMatches.resolves([2, 3, 4].map((id, i) => makeMatchInfo({
            ACTION_INDEX: id,
            GET_ADDRESS: 'mMaker' + String(i).padEnd(28, String(i)),
            GIVE_REMAINING: '100', GET_REMAINING: '10', GET_PRICE: '10',
        })));
        indexer.indexerDb.createActionIndex.resolves(900, 901, 902);
        const start = contractWork.MAX_CALL_WORK_UNITS - contractWork.ORDER_MATCH_UNITS;
        const data = createBaseData({
            ACTION: 'ORDER_MATCH', BLOCK_INDEX: 1, BLOCK_TIME: 1700000000,
            ACTION_INDEX: 1, IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: start },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });

        await assert.rejects(() => matcher.parse([], data, false),
            /contract work: call limit exceeded/);
        sinon.assert.calledTwice(indexer.indexerDb.createOrderMatch);
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units,
            contractWork.MAX_CALL_WORK_UNITS);
        assert.strictEqual(data.EMISSION_LIMIT_LEDGER.workUnits,
            contractWork.ORDER_MATCH_UNITS);
    });

    it('does not charge a wallet ORDER match', async function(){
        const data = createBaseData({
            BLOCK_INDEX: 1, IS_EMISSION: false,
            CONTRACT_CALL_WORK_LEDGER: { units: 123 },
            EMISSION_LIMIT_LEDGER: { count: 0, workUnits: 0 },
        });
        contractWork.chargeOrderMatch({ config: { NETWORK: 'regtest', COIN: 'BTC' } }, data, 8);
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units, 123);
        assert.strictEqual(data.EMISSION_LIMIT_LEDGER.workUnits, 0);
    });

    it('charges 60 units per offer and historical fill before a page is hydrated', function(){
        const handler = { config: { NETWORK: 'regtest', COIN: 'BTC' } };
        const exact = createBaseData({
            BLOCK_INDEX: 1, IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: contractWork.MAX_CALL_WORK_UNITS - 180 },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });
        assert.strictEqual(contractWork.chargeOrderReads(handler, exact, 2, 1), 180);
        assert.strictEqual(exact.CONTRACT_CALL_WORK_LEDGER.units, contractWork.MAX_CALL_WORK_UNITS);
        assert.strictEqual(exact.EMISSION_LIMIT_LEDGER.workUnits, 180);

        const oneBelow = createBaseData({
            BLOCK_INDEX: 1, IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: contractWork.MAX_CALL_WORK_UNITS - 181 },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });
        assert.strictEqual(contractWork.chargeOrderReads(handler, oneBelow, 2, 1), 180);
        assert.strictEqual(oneBelow.CONTRACT_CALL_WORK_LEDGER.units, contractWork.MAX_CALL_WORK_UNITS - 1);

        const oneAbove = createBaseData({
            BLOCK_INDEX: 1, IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: contractWork.MAX_CALL_WORK_UNITS - 179 },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });
        assert.throws(() => contractWork.chargeOrderReads(handler, oneAbove, 2, 1),
            /contract work: call limit exceeded/);
    });

    it('charges the same total across different page boundaries and never charges a wallet', function(){
        const handler = { config: { NETWORK: 'regtest', COIN: 'BTC' } };
        const whole = createBaseData({
            BLOCK_INDEX: 1, IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: 100 },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });
        const split = createBaseData({
            BLOCK_INDEX: 1, IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: 100 },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });
        contractWork.chargeOrderReads(handler, whole, 10, 5);
        contractWork.chargeOrderReads(handler, split, 4, 2);
        contractWork.chargeOrderReads(handler, split, 6, 3);
        assert.deepStrictEqual(split.CONTRACT_CALL_WORK_LEDGER, whole.CONTRACT_CALL_WORK_LEDGER);
        assert.deepStrictEqual(split.EMISSION_LIMIT_LEDGER, whole.EMISSION_LIMIT_LEDGER);

        const wallet = createBaseData({
            BLOCK_INDEX: 1, IS_EMISSION: false,
            CONTRACT_CALL_WORK_LEDGER: { units: 100 },
            EMISSION_LIMIT_LEDGER: { count: 0, workUnits: 0 },
        });
        assert.strictEqual(contractWork.chargeOrderReads(handler, wallet, 50000, 90000), 0);
        assert.strictEqual(wallet.CONTRACT_CALL_WORK_LEDGER.units, 100);
    });

    it('reports affordable rows and refunds unused prepaid rows exactly', function(){
        const handler = { config: { NETWORK: 'regtest', COIN: 'BTC' } };
        const data = createBaseData({
            BLOCK_INDEX: 1, IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: contractWork.MAX_CALL_WORK_UNITS - 3 * 60 },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });
        assert.strictEqual(contractWork.orderReadCapacity(handler, data, 128), 3);
        contractWork.chargeOrderReads(handler, data, 3, 0);
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units, contractWork.MAX_CALL_WORK_UNITS);
        assert.strictEqual(contractWork.refundOrderReads(handler, data, 2), 120);
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units,
            contractWork.MAX_CALL_WORK_UNITS - 120);
        assert.strictEqual(data.EMISSION_LIMIT_LEDGER.workUnits, 60);
    });
});
