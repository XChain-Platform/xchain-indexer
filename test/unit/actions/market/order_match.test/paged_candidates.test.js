'use strict';

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const OrderMatch = require('../../../../../src/actions/order_match/index.js');
const { createMockIndexer, createBaseData } = require('../../../../fixtures/mocks.js');
const { stubGate } = require('../../../../helpers/gate_modules.js');
const {
    makeActionsCtx, makeOrderInfo, makeMatchInfo,
} = require('./helpers/order_match_harness.js');

const EQUAL_PRICE_ENV = 'XC_MATCH_EQUAL_PRICE_OLDEST_FIRST_REGTEST_ACTIVATION';
const WAITING_PRICE_KEY = 'order_match_waiting_price_activation.ORDER_MATCH_WAITING_PRICE_ACTIVATION';
const originalEqualPriceEnv = process.env[EQUAL_PRICE_ENV];

describe('ORDER match bounded candidate pages @regression @tier1', function(){
    beforeEach(function(){ process.env[EQUAL_PRICE_ENV] = 'armed'; });
    afterEach(function(){
        sinon.restore();
        if(originalEqualPriceEnv === undefined) delete process.env[EQUAL_PRICE_ENV];
        else process.env[EQUAL_PRICE_ENV] = originalEqualPriceEnv;
    });

    function setup(){
        const indexer = createMockIndexer();
        const handler = new OrderMatch(makeActionsCtx(indexer));
        indexer.indexerDb.getOrderMatchBookKey = sinon.stub().resolves({
            give_coin_id: 1, give_tick_id: 2, get_coin_id: 3, get_tick_id: 4,
        });
        indexer.indexerDb.getOrderMatchCandidatePage = sinon.stub();
        indexer.indexerDb.getOrderInfoBatch = sinon.stub();
        indexer.indexerDb.getOrderInfo.resolves(makeOrderInfo({
            GIVE_REMAINING: '1000', GET_REMAINING: '1000',
        }));
        sinon.stub(handler, 'loadOrderLists').resolves({});
        return { indexer, handler };
    }

    it('reserves a bounded page before reading it and charges its fills before hydration', async function(){
        const { indexer, handler } = setup();
        const candidates = Array.from({ length: 2 }, (_, i) => ({
            action_index: 1000 + i,
            match_price_key: String(9000 - i).padStart(320, '0'),
            fill_count: i === 0 ? 2 : 0,
        }));
        indexer.indexerDb.getOrderMatchCandidatePage.callsFake(async (order, options) => {
            assert.strictEqual(options.limit, 128);
            assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units, 100 + 128 * 60);
            return candidates;
        });
        indexer.indexerDb.getOrderInfoBatch.callsFake(async () => {
            assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units, 100 + (2 + 2) * 60);
            return candidates.map(row => makeMatchInfo({ ACTION_INDEX: row.action_index }));
        });
        handler.fillMatch = sinon.stub().callsFake(async (data, orderInfo, matchInfo, order) => {
            assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units, 100 + (2 + 2) * 60);
            order.GIVE_REMAINING = '0';
            return true;
        });
        const data = createBaseData({
            ACTION: 'ORDER_MATCH', ACTION_INDEX: 10, BLOCK_INDEX: 1,
            IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: 100 },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });

        await handler.parse([], data, false);

        sinon.assert.calledOnce(indexer.indexerDb.getOrderMatchCandidatePage);
        sinon.assert.calledOnce(indexer.indexerDb.getOrderInfoBatch);
        sinon.assert.calledOnce(handler.fillMatch);
        assert.ok(indexer.indexerDb.getOrderInfoBatch.firstCall.calledAfter(
            indexer.indexerDb.getOrderMatchCandidatePage.firstCall));
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units, 100 + (2 + 2) * 60);
    });

    it('uses the last candidate as a keyset cursor and reads another page after rejections', async function(){
        const { indexer, handler } = setup();
        const first = Array.from({ length: 128 }, (_, i) => ({
            action_index: 1000 + i,
            match_price_key: String(9000 - i).padStart(320, '0'),
            fill_count: 0,
        }));
        const second = [{ action_index: 2000, match_price_key: '1'.padStart(320, '0'), fill_count: 1 }];
        indexer.indexerDb.getOrderMatchCandidatePage.onFirstCall().resolves(first);
        indexer.indexerDb.getOrderMatchCandidatePage.onSecondCall().resolves(second);
        indexer.indexerDb.getOrderInfoBatch.onFirstCall().resolves(first.map(row => makeMatchInfo({
            ACTION_INDEX: row.action_index,
        })));
        indexer.indexerDb.getOrderInfoBatch.onSecondCall().resolves(second.map(row => makeMatchInfo({
            ACTION_INDEX: row.action_index,
        })));
        handler.fillMatch = sinon.stub().resolves(false);
        const data = createBaseData({
            ACTION: 'ORDER_MATCH', ACTION_INDEX: 10, BLOCK_INDEX: 1,
            IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: 100 },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });

        await handler.parse([], data, false);

        sinon.assert.calledTwice(indexer.indexerDb.getOrderMatchCandidatePage);
        const options = indexer.indexerDb.getOrderMatchCandidatePage.secondCall.args[1];
        assert.strictEqual(options.afterPriceKey, first.at(-1).match_price_key);
        assert.strictEqual(options.afterActionIndex, first.at(-1).action_index);
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units, 100 + (129 + 1) * 60);
    });

    it('reads only the candidate rows that remaining work reserved before refusal', async function(){
        const { indexer, handler } = setup();
        const candidates = Array.from({ length: 3 }, (_, i) => ({
            action_index: 3000 + i,
            match_price_key: String(9000 - i).padStart(320, '0'),
            fill_count: 0,
        }));
        indexer.indexerDb.getOrderMatchCandidatePage.callsFake(async (order, options) => {
            assert.strictEqual(options.limit, 3);
            return candidates;
        });
        indexer.indexerDb.getOrderInfoBatch.resolves(candidates.map(row => makeMatchInfo({
            ACTION_INDEX: row.action_index,
        })));
        handler.fillMatch = sinon.stub().resolves(false);
        const data = createBaseData({
            ACTION: 'ORDER_MATCH', ACTION_INDEX: 10, BLOCK_INDEX: 1,
            IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: 5320000 - 3 * 60 },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });

        await assert.rejects(() => handler.parse([], data, false),
            /contract work: call limit exceeded/);

        sinon.assert.calledOnce(indexer.indexerDb.getOrderMatchCandidatePage);
        sinon.assert.calledOnce(indexer.indexerDb.getOrderInfoBatch);
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units, 5320000);
    });

    it('stops after candidate 128 fills the taker without reserving another page', async function(){
        const { indexer, handler } = setup();
        const candidates = Array.from({ length: 128 }, (_, i) => ({
            action_index: 4000 + i,
            match_price_key: String(9000 - i).padStart(320, '0'),
            fill_count: 0,
        }));
        indexer.indexerDb.getOrderMatchCandidatePage.onFirstCall().resolves(candidates);
        indexer.indexerDb.getOrderMatchCandidatePage.onSecondCall().rejects(
            new Error('a filled taker must not read another page'));
        indexer.indexerDb.getOrderInfoBatch.resolves(candidates.map(row => makeMatchInfo({
            ACTION_INDEX: row.action_index,
        })));
        handler.fillMatch = sinon.stub().callsFake(async (data, orderInfo, matchInfo, order) => {
            if(matchInfo.ACTION_INDEX === candidates.at(-1).action_index)
                order.GIVE_REMAINING = '0';
            return true;
        });
        const data = createBaseData({
            ACTION: 'ORDER_MATCH', ACTION_INDEX: 10, BLOCK_INDEX: 1,
            IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: { units: 5320000 - 128 * 60 },
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
        });

        await handler.parse([], data, false);

        sinon.assert.calledOnce(indexer.indexerDb.getOrderMatchCandidatePage);
        sinon.assert.calledOnce(indexer.indexerDb.getOrderInfoBatch);
        assert.strictEqual(handler.fillMatch.callCount, 128);
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units, 5320000);
    });

    it('settles several pages at each waiting price with the same result as a full read', async function(){
        stubGate(sinon, WAITING_PRICE_KEY, true);
        const waiting = Array.from({ length: 257 }, (_, i) => {
            const price = String(1000 + i);
            return makeMatchInfo({
                ACTION_INDEX: 5000 + i,
                GIVE_AMOUNT: '1', GIVE_REMAINING: '1',
                GET_AMOUNT: price, GET_REMAINING: price,
                GIVE_PRICE: price, GET_PRICE: `0.${'0'.repeat(63)}1`,
            });
        });
        const total = waiting.reduce((sum, row) => sum + BigInt(row.GET_AMOUNT), 0n);
        const incoming = makeOrderInfo({
            GIVE_AMOUNT: String(total), GIVE_REMAINING: String(total),
            GET_AMOUNT: String(waiting.length), GET_REMAINING: String(waiting.length),
            GIVE_PRICE: '0.001', GET_PRICE: '1000',
        });
        const candidates = waiting.map((row, i) => ({
            action_index: row.ACTION_INDEX,
            match_price_key: String(waiting.length - i).padStart(320, '0'),
            fill_count: 0,
        }));
        const byIndex = new Map(waiting.map(row => [row.ACTION_INDEX, row]));

        const run = async (paged) => {
            const { indexer, handler } = setup();
            indexer.indexerDb.getOrderInfo.resolves(incoming);
            handler.loadOrderLists.resolves({
                giveTokenInfo: { DECIMALS: 0 }, getTokenInfo: { DECIMALS: 0 },
            });
            if(paged){
                indexer.indexerDb.getOrderMatchCandidatePage.callsFake(async (_order, options) => {
                    let offset = options.afterActionIndex === undefined ? 0 :
                        candidates.findIndex(row => row.action_index === options.afterActionIndex) + 1;
                    return candidates.slice(offset, offset + options.limit);
                });
                indexer.indexerDb.getOrderInfoBatch.callsFake(async rows =>
                    rows.map(row => byIndex.get(row.action_index)));
            } else {
                handler.actions.protocolChanges.isEnabled.resolves(false);
                indexer.indexerDb.findOrderMatches.resolves(waiting);
            }
            const fills = [];
            handler.fillMatch = sinon.stub().callsFake(async (data, orderInfo, matchInfo, order) => {
                const fill = handler.computeFillAmounts(orderInfo, matchInfo, order, {
                    giveTokenInfo: { DECIMALS: 0 }, getTokenInfo: { DECIMALS: 0 },
                }, data);
                fills.push([matchInfo.ACTION_INDEX, String(fill.give_amount), String(fill.get_amount)]);
                order.GIVE_REMAINING = handler.util.bcsub(order.GIVE_REMAINING, fill.give_amount, 0);
                order.GET_REMAINING = handler.util.bcsub(order.GET_REMAINING, fill.get_amount, 0);
                return true;
            });
            const data = createBaseData({
                ACTION: 'ORDER_MATCH', ACTION_INDEX: 10, BLOCK_INDEX: 1,
                IS_EMISSION: true,
                CONTRACT_CALL_WORK_LEDGER: { units: 100 },
                EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 0 },
            });
            await handler.parse([], data, false);
            return { fills, pageCalls: indexer.indexerDb.getOrderMatchCandidatePage.callCount };
        };

        const paged = await run(true);
        const full = await run(false);
        assert.strictEqual(paged.pageCalls, 3);
        assert.deepStrictEqual(paged.fills, full.fills);
        assert.deepStrictEqual(paged.fills.map(fill => fill.slice(1)),
            waiting.map(row => [row.GET_AMOUNT, '1']));
    });
});
