// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// Order_Match ownership orders: token ownership transfer on either give side
// and single-fill enforcement.
// Part of the Order_Match suite; see ../order_match.test.js.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon  = require('sinon');
const { createBaseData, createMockIndexer, createTokenInfo } = require('../../../../fixtures/mocks');
const { stubGate } = require('../../../../helpers/gate_modules.js');
const Order = require('../../../../../src/actions/order/index.js');
const OrderMatch = require('../../../../../src/actions/order_match/index.js');
const {
    BLOCK_TIME, makeOrderInfo, makeMatchInfo, useOrderMatchHarness,
} = require('./helpers/order_match_harness.js');

// Each test gets a fresh harness from useOrderMatchHarness; bind() hands it to
// the names the test bodies use.
let indexer, orderMatch;
const bind = (h) => { ({ indexer, orderMatch } = h); };
const OWNERSHIP_GATE = 'ownership_escrow_holder_activation.OWNERSHIP_ESCROW_HOLDER_ACTIVATION';

// ─── Ownership order matching ─────────────────────────────────────────

describe('Order_Match action handler @regression @tier2', function () {
    useOrderMatchHarness(bind);

    it('settles a waiting ownership offer at its price when the incoming bid is higher', async function () {
        const transferSpy = sinon.stub(indexer.util, 'transferTokenOwnership').resolves();
        const incoming = makeOrderInfo({
            GIVE_OWNERSHIP: 0, GET_OWNERSHIP: 1,
            GIVE_TICK: 'PEPECASH', GIVE_AMOUNT: '5000', GIVE_REMAINING: '5000',
            GET_TICK: 'RAREPEPE', GET_AMOUNT: '1', GET_REMAINING: '1',
            GIVE_PRICE: '0.0002', GET_PRICE: '5000',
        });
        const waiting = makeMatchInfo({
            GIVE_OWNERSHIP: 1, GET_OWNERSHIP: 0,
            GIVE_TICK: 'RAREPEPE', GIVE_AMOUNT: '1', GIVE_REMAINING: '1',
            GET_TICK: 'PEPECASH', GET_AMOUNT: '300', GET_REMAINING: '300',
            GIVE_PRICE: '300',
            GET_PRICE: '0.003333333333333333333333333333333333333333333333333333333333333333',
        });
        indexer.indexerDb.getOrderInfo.resolves(incoming);
        indexer.indexerDb.findOrderMatches.resolves([waiting]);
        indexer.indexerDb.getTokenEscrow.resolves(waiting['ACTION_INDEX']);
        indexer.indexerDb.getTokenInfo.withArgs('RAREPEPE', sinon.match.any, sinon.match.any)
            .resolves(createTokenInfo({ TICK: 'RAREPEPE', OWNER: waiting['SOURCE'], DECIMALS: 0 }));

        const data = createBaseData({ ACTION: 'ORDER_MATCH', BLOCK_TIME, ACTION_INDEX: 1 });
        await orderMatch.parse([], data, false);

        sinon.assert.calledOnce(transferSpy);
        const settled = indexer.indexerDb.createOrderMatch.firstCall.args[0];
        assert.strictEqual(String(settled['MATCH_GIVE_AMOUNT']), '300');
        assert.strictEqual(String(settled['MATCH_GET_AMOUNT']), '1');
    });

    for(const payment of [
        { label: '8-decimal token', tick: 'PEPECASH', decimals: 8 },
        { label: '0-decimal token', tick: 'PEPECASH', decimals: 0 },
        { label: 'native coin', tick: null, decimals: 8 },
    ]){
        it(`settles ownership prices for every arrival case with ${payment.label}`, async function () {
            const cases = [
                { label: 'sale arrives', incomingSale: true, bid: '500', ask: '300', fill: ['1', '300'] },
                { label: 'bid arrives', incomingSale: false, bid: '500', ask: '300', fill: ['300', '1'] },
                { label: 'equal prices', incomingSale: true, bid: '300', ask: '300', fill: ['1', '300'] },
                { label: 'bid too low', incomingSale: true, bid: '200', ask: '300', fill: null },
            ];
            for(const testCase of cases){
                sinon.resetHistory();
                const saleFields = {
                    GIVE_OWNERSHIP: 1, GET_OWNERSHIP: 0,
                    GIVE_TICK: 'RAREPEPE', GIVE_AMOUNT: '1', GIVE_REMAINING: '1',
                    GET_TICK: payment.tick, GET_AMOUNT: testCase.ask, GET_REMAINING: testCase.ask,
                    GIVE_PRICE: testCase.ask,
                    GET_PRICE: indexer.util.bcdiv('1', testCase.ask, 64),
                };
                const bidFields = {
                    GIVE_OWNERSHIP: 0, GET_OWNERSHIP: 1,
                    GIVE_TICK: payment.tick, GIVE_AMOUNT: testCase.bid, GIVE_REMAINING: testCase.bid,
                    GET_TICK: 'RAREPEPE', GET_AMOUNT: '1', GET_REMAINING: '1',
                    GIVE_PRICE: indexer.util.bcdiv('1', testCase.bid, 64),
                    GET_PRICE: testCase.bid,
                };
                const incoming = testCase.incomingSale ? makeOrderInfo(saleFields) : makeOrderInfo(bidFields);
                const waiting = testCase.incomingSale ? makeMatchInfo(bidFields) : makeMatchInfo(saleFields);
                const seller = testCase.incomingSale ? incoming : waiting;
                indexer.indexerDb.getOrderInfo.resolves(incoming);
                indexer.indexerDb.findOrderMatches.resolves([waiting]);
                indexer.indexerDb.getTokenEscrow.resolves(seller['ACTION_INDEX']);
                indexer.indexerDb.getTokenInfo.withArgs('RAREPEPE', sinon.match.any, sinon.match.any)
                    .resolves(createTokenInfo({ TICK: 'RAREPEPE', OWNER: seller['SOURCE'], DECIMALS: 0 }));
                if(payment.tick){
                    indexer.indexerDb.getTokenInfo.withArgs(payment.tick, sinon.match.any, sinon.match.any)
                        .resolves(createTokenInfo({ TICK: payment.tick, DECIMALS: payment.decimals }));
                }

                const data = createBaseData({ ACTION: 'ORDER_MATCH', BLOCK_TIME, ACTION_INDEX: 1 });
                await orderMatch.parse([], data, false);

                if(!testCase.fill){
                    sinon.assert.notCalled(indexer.indexerDb.createOrderMatch);
                    sinon.assert.notCalled(indexer.indexerDb.createCoinpayObligation);
                    sinon.assert.notCalled(indexer.indexerDb.createIssue);
                    continue;
                }
                sinon.assert.calledOnce(indexer.indexerDb.createOrderMatch);
                assert.deepStrictEqual([
                    String(data['MATCH_GIVE_AMOUNT']), String(data['MATCH_GET_AMOUNT']),
                ], testCase.fill, testCase.label);
                if(payment.tick){
                    sinon.assert.calledOnce(indexer.indexerDb.createIssue);
                    sinon.assert.notCalled(indexer.indexerDb.createCoinpayObligation);
                } else {
                    sinon.assert.notCalled(indexer.indexerDb.createIssue);
                    sinon.assert.calledOnce(indexer.indexerDb.createCoinpayObligation);
                    assert.strictEqual(String(indexer.indexerDb.createCoinpayObligation.firstCall.args[0]['COIN_AMOUNT']), '300');
                }
            }
        });
    }

    it('GIVE_OWNERSHIP=1 on orderInfo calls transferTokenOwnership for the give side', async function () {
        const transferSpy = sinon.stub(indexer.util, 'transferTokenOwnership').resolves();

        // Compatibility filter: match.GIVE_OWNERSHIP must == orderInfo.GET_OWNERSHIP (0)
        //                       match.GET_OWNERSHIP  must == orderInfo.GIVE_OWNERSHIP (1)
        const ownershipOrder = makeOrderInfo({
            GIVE_OWNERSHIP: 1,
            GET_OWNERSHIP:  0,
            GIVE_TICK:      'RAREPEPE',
            GIVE_AMOUNT:    '1',
            GIVE_REMAINING: '1',
            GIVE_PRICE:     '100',
            GET_TICK:       'PEPECASH',
            GET_AMOUNT:     '100',
            GET_REMAINING:  '100',
            GET_PRICE:      '0.01',
        });
        const counterMatch = makeMatchInfo({
            GIVE_OWNERSHIP: 0,  // must equal orderInfo.GET_OWNERSHIP
            GET_OWNERSHIP:  1,  // must equal orderInfo.GIVE_OWNERSHIP
            GIVE_TICK:      'PEPECASH',
            GIVE_AMOUNT:    '100',
            GIVE_REMAINING: '100',
            GET_TICK:       'RAREPEPE',
            GET_AMOUNT:     '1',
            GET_REMAINING:  '1',
            GET_PRICE:      '100',
        });

        indexer.indexerDb.getOrderInfo.resolves(ownershipOrder);
        indexer.indexerDb.findOrderMatches.resolves([counterMatch]);
        indexer.indexerDb.getTokenEscrow.resolves(ownershipOrder['ACTION_INDEX']);

        const data = createBaseData({ ACTION: 'ORDER_MATCH', BLOCK_TIME, ACTION_INDEX: 1 });
        await orderMatch.parse([], data, false);

        sinon.assert.called(transferSpy);
    });
});

describe('ORDER ownership sale path @regression @tier1', function () {
    afterEach(function(){ sinon.restore(); });

    it('parses, validates, matches, and settles every arrival and payment case', async function () {
        const seller = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH';
        const buyer = 'mjrCrhL4qjKo1oGYJb78Lp8GoBiF6yFTZM';
        const expiration = BLOCK_TIME + 86400;
        const payments = [
            { tick: 'PEPECASH', decimals: 8 },
            { tick: 'PEPECASH', decimals: 0 },
            { tick: null, decimals: 8 },
        ];
        const cases = [
            { incomingSale: true, bid: '500', ask: '300', fill: ['1', '300'] },
            { incomingSale: false, bid: '500', ask: '300', fill: ['300', '1'] },
            { incomingSale: true, bid: '300', ask: '300', fill: ['1', '300'] },
            { incomingSale: true, bid: '200', ask: '300', fill: null },
        ];

        for(const payment of payments){
            for(const testCase of cases){
                const indexer = createMockIndexer();
                const db = indexer.indexerDb;
                const stored = [];
                const matches = [];
                let ownershipEscrow = null;
                let nextAction = 100;
                db.setTokenEscrow = sinon.stub().callsFake(async (_tick, actionIndex) => {
                    ownershipEscrow = actionIndex;
                });
                db.clearTokenEscrow.callsFake(async () => { ownershipEscrow = null; });
                db.getTokenEscrow.callsFake(async () => ownershipEscrow);
                db.isActionAllowed.resolves(true);
                db.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
                db.getAddressBalances.resolves({ 1: '100000', 20: '100000' });
                db.getTickerId.callsFake(async tick => tick === 'PEPECASH' ? 20 : 1);
                db.getTokenInfo.withArgs('RAREPEPE', sinon.match.any, sinon.match.any)
                    .resolves(createTokenInfo({
                        TICK: 'RAREPEPE', TICK_ID: 10, OWNER: seller, DECIMALS: 0,
                        ALLOW_LIST: null, BLOCK_LIST: null,
                    }));
                db.getTokenInfo.withArgs('PEPECASH', sinon.match.any, sinon.match.any)
                    .resolves(createTokenInfo({
                        TICK: 'PEPECASH', TICK_ID: 20, DECIMALS: payment.decimals,
                        ALLOW_LIST: null, BLOCK_LIST: null,
                    }));
                db.getTokenInfo.withArgs(indexer.config.GAS, sinon.match.any, sinon.match.any)
                    .resolves(createTokenInfo({ TICK: indexer.config.GAS, TICK_ID: 1, DECIMALS: 8 }));
                db.createOrder.callsFake(async data => {
                    const giveAmount = Number(data.GIVE_OWNERSHIP || 0) === 1 ? '1' : data.GIVE_AMOUNT;
                    const getAmount = Number(data.GET_OWNERSHIP || 0) === 1 ? '1' : data.GET_AMOUNT;
                    stored.push({
                        ...data,
                        GIVE_AMOUNT: giveAmount, GIVE_REMAINING: giveAmount,
                        GET_AMOUNT: getAmount, GET_REMAINING: getAmount,
                        GIVE_PRICE: indexer.util.getPrice(getAmount, giveAmount),
                        GET_PRICE: indexer.util.getPrice(giveAmount, getAmount),
                        ORDER_STATUS: 'open',
                    });
                });
                db.getOrderInfo.callsFake(async (_coin, actionIndex) =>
                    stored.find(row => Number(row.ACTION_INDEX) === Number(actionIndex)) || null);
                db.findOrderMatches.callsFake(async incoming =>
                    stored.filter(row => row.ACTION_INDEX !== incoming.ACTION_INDEX));
                db.createActionIndex.callsFake(async () => nextAction++);
                db.createOrderMatch.callsFake(async data => matches.push([
                    String(data.MATCH_GIVE_AMOUNT), String(data.MATCH_GET_AMOUNT), data.STATUS,
                ]));
                const protocols = {
                    isDefined: sinon.stub().returns(true),
                    isEnabled: sinon.stub().callsFake(async name => name === 'COINPAY_NATIVE_RECIPROCITY'),
                };
                const actions = {
                    config: indexer.config, util: indexer.util, mapper: indexer.mapper,
                    decoderDb: indexer.decoderDb, indexerDb: db, protocolChanges: protocols,
                };
                const orderMatch = new OrderMatch(actions);
                actions.processAction = sinon.stub().callsFake(async name => {
                    assert.strictEqual(name, 'ORDER_MATCH');
                    const origin = stored[stored.length - 1];
                    await orderMatch.parse([], {
                        ...origin, ACTION: 'ORDER_MATCH', BLOCK_INDEX: origin.BLOCK_INDEX,
                        BLOCK_TIME: origin.BLOCK_TIME,
                    }, false);
                });
                const order = new Order(actions);
                const saleParams = ['0', 'BTC', 'RAREPEPE', '', '1', 'BTC', payment.tick || '',
                    testCase.ask, '0', seller, String(expiration), '', '', ''];
                const bidParams = ['0', 'BTC', payment.tick || '', testCase.bid, '0', 'BTC',
                    'RAREPEPE', '', '1', buyer, String(expiration), '', '', ''];
                const arrivals = testCase.incomingSale
                    ? [[bidParams, buyer], [saleParams, seller]]
                    : [[saleParams, seller], [bidParams, buyer]];
                for(let position=0; position<arrivals.length; position++){
                    const data = createBaseData({
                        ACTION: 'ORDER', FORMAT: 0, ACTION_INDEX: position + 1,
                        BLOCK_INDEX: position + 1, BLOCK_TIME, SOURCE: arrivals[position][1], COIN: 'BTC',
                    });
                    await order.parse(arrivals[position][0], data, false);
                    assert.strictEqual(data.STATUS, 'valid');
                }

                if(testCase.fill){
                    assert.deepStrictEqual(matches.map(row => row.slice(0, 2)), [testCase.fill]);
                    if(payment.tick){
                        sinon.assert.calledOnce(db.createIssue);
                        sinon.assert.notCalled(db.createCoinpayObligation);
                    } else {
                        sinon.assert.notCalled(db.createIssue);
                        sinon.assert.calledOnce(db.createCoinpayObligation);
                    }
                } else {
                    assert.deepStrictEqual(matches, []);
                    sinon.assert.notCalled(db.createIssue);
                    sinon.assert.notCalled(db.createCoinpayObligation);
                }
                sinon.restore();
            }
        }
    });
});

describe('Order_Match action handler @regression @tier2', function () {
    useOrderMatchHarness(bind);

    it('GIVE_OWNERSHIP=1 on matchInfo calls transferTokenOwnership for the match give side', async function () {
        const transferSpy = sinon.stub(indexer.util, 'transferTokenOwnership').resolves();

        // Compatibility filter: match.GIVE_OWNERSHIP must == orderInfo.GET_OWNERSHIP (1)
        //                       match.GET_OWNERSHIP  must == orderInfo.GIVE_OWNERSHIP (0)
        const regularOrder = makeOrderInfo({
            GIVE_OWNERSHIP: 0,
            GET_OWNERSHIP:  1,
            GIVE_TICK:      'PEPECASH',
            GIVE_AMOUNT:    '100',
            GIVE_REMAINING: '100',
            GIVE_PRICE:     '0.01',
            GET_TICK:       'RAREPEPE',
            GET_AMOUNT:     '1',
            GET_REMAINING:  '1',
            GET_PRICE:      '100',
        });
        const ownershipMatch = makeMatchInfo({
            GIVE_OWNERSHIP: 1,  // must equal orderInfo.GET_OWNERSHIP
            GET_OWNERSHIP:  0,  // must equal orderInfo.GIVE_OWNERSHIP
            GIVE_TICK:      'RAREPEPE',
            GIVE_AMOUNT:    '1',
            GIVE_REMAINING: '1',
            GET_TICK:       'PEPECASH',
            GET_AMOUNT:     '100',
            GET_REMAINING:  '100',
            GET_PRICE:      '0.01',
        });

        indexer.indexerDb.getOrderInfo.resolves(regularOrder);
        indexer.indexerDb.findOrderMatches.resolves([ownershipMatch]);
        indexer.indexerDb.getTokenEscrow.resolves(ownershipMatch['ACTION_INDEX']);
        indexer.indexerDb.getTokenInfo.withArgs('RAREPEPE', sinon.match.any, sinon.match.any)
            .resolves(createTokenInfo({ TICK: 'RAREPEPE', OWNER: ownershipMatch['SOURCE'] }));

        const data = createBaseData({ ACTION: 'ORDER_MATCH', BLOCK_TIME, ACTION_INDEX: 1 });
        await orderMatch.parse([], data, false);

        sinon.assert.called(transferSpy);
    });
});

describe('Order_Match action handler @regression @tier2', function () {
    useOrderMatchHarness(bind);

    function ownershipPair(){
        return [
            makeOrderInfo({ GIVE_OWNERSHIP: 1, GIVE_AMOUNT: '1', GIVE_REMAINING: '1',
                GIVE_PRICE: '100', GET_AMOUNT: '100', GET_REMAINING: '100', GET_PRICE: '0.01' }),
            makeMatchInfo({ GET_OWNERSHIP: 1, GIVE_AMOUNT: '100', GIVE_REMAINING: '100',
                GET_AMOUNT: '1', GET_REMAINING: '1', GET_PRICE: '100' }),
        ];
    }

    async function runPair(orderInfo, matchInfo){
        indexer.indexerDb.getOrderInfo.resolves(orderInfo);
        indexer.indexerDb.findOrderMatches.resolves([matchInfo]);
        await orderMatch.parse([], createBaseData({ ACTION: 'ORDER_MATCH', BLOCK_TIME }), false);
    }

    it('refuses an ownership match before booking when another offer holds the gate', async function () {
        const [orderInfo, matchInfo] = ownershipPair();
        indexer.indexerDb.getTokenEscrow.resolves(77);
        await runPair(orderInfo, matchInfo);
        sinon.assert.notCalled(indexer.indexerDb.createOrderMatch);
    });

    it('refuses an ownership match when the offer source no longer owns the token', async function () {
        const [orderInfo, matchInfo] = ownershipPair();
        indexer.indexerDb.getTokenEscrow.resolves(orderInfo['ACTION_INDEX']);
        const token = await indexer.indexerDb.getTokenInfo('RAREPEPE', 0, 0);
        token['OWNER'] = 'mDifferentOwnerXXXXXXXXXXXXXXXXXXXXXX';
        await runPair(orderInfo, matchInfo);
        sinon.assert.notCalled(indexer.indexerDb.createOrderMatch);
    });

    it('keeps legacy ownership matching below the holder activation', async function () {
        stubGate(sinon, OWNERSHIP_GATE, false);
        const [orderInfo, matchInfo] = ownershipPair();
        indexer.indexerDb.getTokenEscrow.resolves(77);
        await runPair(orderInfo, matchInfo);
        sinon.assert.calledOnce(indexer.indexerDb.createOrderMatch);
        sinon.assert.notCalled(indexer.indexerDb.getTokenEscrow);
    });
});

// ─── Ownership single-fill enforcement ────────────────────────────────

describe('Order_Match action handler @regression @tier2', function () {
    useOrderMatchHarness(bind);

    it('ownership order: skipped when amounts are not exactly equal (single-fill enforcement)', async function () {
        // orderInfo has GIVE_OWNERSHIP=1, GIVE_REMAINING=1, GET_REMAINING=100
        // match offers only 50 PEPECASH (half of expected 100) → rejected
        const ownershipOrder = makeOrderInfo({
            GIVE_OWNERSHIP: 1,
            GET_OWNERSHIP:  0,
            GIVE_AMOUNT:    '1',
            GIVE_REMAINING: '1',
            GIVE_PRICE:     '100',
            GET_REMAINING:  '100',
            GET_AMOUNT:     '100',
            GET_PRICE:      '0.01',
        });
        const partialMatch = makeMatchInfo({
            GIVE_OWNERSHIP: 0,
            GET_OWNERSHIP:  1,
            GIVE_TICK:      'PEPECASH',
            GIVE_REMAINING: '50',   // only half the required 100
            GET_TICK:       'RAREPEPE',
            GET_REMAINING:  '1',
            GET_PRICE:      '100',
        });

        indexer.indexerDb.getOrderInfo.resolves(ownershipOrder);
        indexer.indexerDb.findOrderMatches.resolves([partialMatch]);

        const data = createBaseData({ ACTION: 'ORDER_MATCH', BLOCK_TIME, ACTION_INDEX: 1 });
        await orderMatch.parse([], data, false);

        // Single-fill enforcement : must skip partial matches for ownership orders
        sinon.assert.notCalled(indexer.indexerDb.createOrderMatch);
    });
});
