// Copyright 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData, createMockIndexer, createTokenInfo } = require('../../../../fixtures/mocks');
const OrderMatch = require('../../../../../src/actions/order_match/index.js');
const { stubGate } = require('../../../../helpers/gate_modules.js');

const WAITING_PRICE_KEY = 'order_match_waiting_price_activation.ORDER_MATCH_WAITING_PRICE_ACTIVATION';

function handler(){
    const indexer = createMockIndexer();
    return {
        indexer,
        match: new OrderMatch({
            config: indexer.config,
            util: indexer.util,
            mapper: indexer.mapper,
            decoderDb: indexer.decoderDb,
            indexerDb: indexer.indexerDb,
            protocolChanges: { isEnabled: sinon.stub().resolves(true) },
        }),
    };
}

function token(decimals){
    return createTokenInfo({ DECIMALS: decimals, ALLOW_LIST: null, BLOCK_LIST: null });
}

function order(values){
    return {
        GIVE_AMOUNT: values.giveAmount,
        GET_AMOUNT: values.getAmount,
        GIVE_REMAINING: values.giveRemaining ?? values.giveAmount,
        GET_REMAINING: values.getRemaining ?? values.getAmount,
        GIVE_PRICE: values.givePrice,
        GET_PRICE: values.getPrice,
        GIVE_TICK: values.giveTick === undefined ? 'GIVE' : values.giveTick,
        GET_TICK: values.getTick === undefined ? 'GET' : values.getTick,
    };
}

function fill(match, incoming, waiting, giveDecimals=8, getDecimals=8, remaining=incoming){
    return match.computeFillAmounts(incoming, waiting, remaining, {
        giveTokenInfo: incoming.GIVE_TICK === null ? null : token(giveDecimals),
        getTokenInfo: incoming.GET_TICK === null ? null : token(getDecimals),
    }, { BLOCK_INDEX: 1 });
}

function strings(result){
    return [String(result.give_amount), String(result.get_amount)];
}

function fixed(units, decimals){
    const scale = 10n ** BigInt(decimals);
    const whole = units / scale;
    const fraction = String(units % scale).padStart(decimals, '0').replace(/0+$/, '');
    return fraction.length === 0 ? String(whole) : `${whole}.${fraction}`;
}

function fixedUnits(value, decimals){
    const match = String(value).match(/^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
    assert.ok(match, `not a decimal amount: ${value}`);
    const fraction = match[2] || '';
    const exponent = Number(match[3] || 0);
    const digits = BigInt(match[1] + fraction);
    const shift = decimals + exponent - fraction.length;
    if(shift >= 0)
        return digits * (10n ** BigInt(shift));
    const divisor = 10n ** BigInt(-shift);
    assert.strictEqual(digits % divisor, 0n, `${value} is off the ${decimals}-decimal grid`);
    return digits / divisor;
}

function minimum(values){
    return values.reduce((least, value) => value < least ? value : least);
}

function divideUp(numerator, denominator){
    return (numerator + denominator - 1n) / denominator;
}

// Independent smallest-unit model. A fill receives no more than the incoming
// budget can buy, the incoming quantity still requested, or the waiting stock.
// Payment is then the waiting order's ratio, rounded up to its smallest unit.
function waitingFillModel(incoming, waiting){
    const availablePayment = minimum([incoming.giveRemaining, waiting.getRemaining]);
    const affordable = availablePayment * waiting.giveAmount / waiting.getAmount;
    const received = minimum([affordable, incoming.getRemaining, waiting.giveRemaining]);
    const paid = received === 0n ? 0n : divideUp(received * waiting.getAmount, waiting.giveAmount);
    return { paid, received };
}

describe('ORDER_MATCH waiting offer price @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('uses the waiting seller price for token and native-coin buys in both directions', function(){
        stubGate(sinon, WAITING_PRICE_KEY, true);
        const { match } = handler();

        const incomingBuyer = order({
            giveAmount: '50000', getAmount: '10', givePrice: '0.0002', getPrice: '5000',
        });
        const waitingSeller = order({
            giveAmount: '10', getAmount: '3000', givePrice: '300',
            getPrice: '0.003333333333333333333333333333333333333333333333333333333333333333',
            giveTick: 'GET', getTick: 'GIVE',
        });
        assert.deepStrictEqual(strings(fill(match, incomingBuyer, waitingSeller)), ['3000', '10']);

        incomingBuyer.GIVE_TICK = null;
        waitingSeller.GET_TICK = null;
        assert.deepStrictEqual(strings(fill(match, incomingBuyer, waitingSeller)), ['3000', '10']);

        const incomingSeller = order({
            giveAmount: '10', getAmount: '3000', givePrice: '300',
            getPrice: '0.003333333333333333333333333333333333333333333333333333333333333333',
        });
        const waitingBuyer = order({
            giveAmount: '50000', getAmount: '10', givePrice: '0.0002', getPrice: '5000',
            giveTick: 'GET', getTick: 'GIVE',
        });
        assert.deepStrictEqual(strings(fill(match, incomingSeller, waitingBuyer)), ['0.6', '3000']);

        incomingSeller.GET_TICK = null;
        waitingBuyer.GIVE_TICK = null;
        assert.deepStrictEqual(strings(fill(match, incomingSeller, waitingBuyer)), ['0.6', '3000']);
    });

    it('keeps the incoming-price amounts byte-identical below activation', function(){
        stubGate(sinon, WAITING_PRICE_KEY, false);
        const { match } = handler();
        const incoming = order({
            giveAmount: '50000', getAmount: '10', givePrice: '0.0002', getPrice: '5000',
        });
        const waiting = order({
            giveAmount: '10', getAmount: '3000', givePrice: '300',
            getPrice: '0.003333333333333333333333333333333333333333333333333333333333333333',
            giveTick: 'GET', getTick: 'GIVE',
        });
        assert.deepStrictEqual(strings(fill(match, incoming, waiting)), ['3000', '0.6']);
    });

    for(const decimals of [0, 8, 18]){
        it(`rounds a ${decimals}-decimal waiting fill toward the waiting offer by less than one incoming unit`, function(){
            stubGate(sinon, WAITING_PRICE_KEY, true);
            const { match } = handler();
            const unit = decimals === 0 ? '1' : `0.${'0'.repeat(decimals - 1)}1`;
            const threeUnits = decimals === 0 ? '3' : `0.${'0'.repeat(decimals - 1)}3`;
            const incoming = order({
                giveAmount: unit, getAmount: threeUnits, givePrice: '3', getPrice: '0.3333333333333333333333333333333333333333333333333333333333333333',
            });
            const waiting = order({
                giveAmount: decimals === 0 ? '3' : `0.${'0'.repeat(decimals - 1)}3`,
                getAmount: decimals === 0 ? '2' : `0.${'0'.repeat(decimals - 1)}2`,
                givePrice: '0.6666666666666666666666666666666666666666666666666666666666666667',
                getPrice: '1.5', giveTick: 'GET', getTick: 'GIVE',
            });
            const expected = decimals === 0 ? '1' : `1e-${decimals}`;
            assert.deepStrictEqual(strings(fill(match, incoming, waiting, decimals, decimals)), [expected, expected]);
        });
    }

    it('drops a fill when the waiting side would round below one smallest unit', function(){
        stubGate(sinon, WAITING_PRICE_KEY, true);
        const { match } = handler();
        const incoming = order({
            giveAmount: '0.4', getAmount: '1', givePrice: '2.5', getPrice: '0.4',
        });
        const waiting = order({
            giveAmount: '1', getAmount: '1', givePrice: '1', getPrice: '1',
            giveTick: 'GET', getTick: 'GIVE',
        });
        assert.deepStrictEqual(strings(fill(match, incoming, waiting, 8, 0)), ['0', '0']);
    });

    it('caps the received amount at the incoming quantity and leaves the rest of the offer open', function(){
        stubGate(sinon, WAITING_PRICE_KEY, true);
        const { match } = handler();
        const incoming = order({
            giveAmount: '500', getAmount: '1', givePrice: '0.002', getPrice: '500',
        });
        const waiting = order({
            giveAmount: '10', getAmount: '300', givePrice: '30',
            getPrice: '0.0333333333333333333333333333333333333333333333333333333333333333',
            giveTick: 'GET', getTick: 'GIVE',
        });

        assert.deepStrictEqual(strings(fill(match, incoming, waiting, 0, 0)), ['30', '1']);
    });

    it('records the waiting-price native amount with the existing payment window', async function(){
        stubGate(sinon, WAITING_PRICE_KEY, true);
        const { indexer, match } = handler();
        const incoming = {
            ...order({ giveAmount: '500', getAmount: '1', givePrice: '0.002', getPrice: '500',
                giveTick: null, getTick: 'GET' }),
            ACTION_INDEX: 1, SOURCE: 'payer', GET_ADDRESS: 'buyer', GIVE_COIN: 'BTC', GET_COIN: 'BTC',
        };
        const waiting = {
            ...order({ giveAmount: '10', getAmount: '300', givePrice: '30',
                getPrice: '0.0333333333333333333333333333333333333333333333333333333333333333',
                giveTick: 'GET', getTick: null }),
            ACTION_INDEX: 2, SOURCE: 'seller', GET_ADDRESS: 'seller', GIVE_COIN: 'BTC', GET_COIN: 'BTC',
        };
        const running = { GIVE_REMAINING: '500', GET_REMAINING: '1' };
        const waitingRemaining = { GIVE_REMAINING: '10', GET_REMAINING: '300' };
        const data = createBaseData({ BLOCK_INDEX: 1, BLOCK_TIME: 1700000000, ACTION_INDEX: 3 });
        const calculated = fill(match, incoming, waiting, 8, 0, running);

        await match.settleFill(data, incoming, waiting, running, waitingRemaining, calculated);

        const obligation = indexer.indexerDb.createCoinpayObligation.firstCall.args[0];
        assert.strictEqual(String(obligation.COIN_AMOUNT), '30');
        assert.strictEqual(obligation.EXPIRATION, data.BLOCK_TIME + indexer.config.COINPAY_EXPIRATION);
        assert.strictEqual(data.STATUS, 'pending_coinpay');
    });

    it('matches an independent state model across sequential fills with ownership orders mixed in', function(){
        stubGate(sinon, WAITING_PRICE_KEY, true);
        const { indexer, match } = handler();
        let state = 0x6d2b79f5;
        const random = (limit) => {
            state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x9e3779b9) >>> 0;
            return 1n + BigInt(state % limit);
        };
        for(const decimals of [0, 8, 18]){
            for(let book=0; book<500; book++){
                const makers = Array.from({ length: 3 }, () => ({
                    giveAmount: random(997),
                    getAmount: random(991),
                }));
                const wanted = makers[0].giveAmount + makers[1].giveAmount +
                    divideUp(makers[2].giveAmount, 2n);
                const dearest = makers.reduce((best, maker) =>
                    maker.getAmount * best.giveAmount > best.getAmount * maker.giveAmount ? maker : best);
                const budget = divideUp(wanted * dearest.getAmount, dearest.giveAmount) + wanted;
                const incomingModel = {
                    giveAmount: budget, getAmount: wanted,
                    giveRemaining: budget, getRemaining: wanted,
                };
                const incoming = order({
                    giveAmount: fixed(budget, decimals), getAmount: fixed(wanted, decimals),
                    givePrice: indexer.util.bcdiv(fixed(wanted, decimals), fixed(budget, decimals), 64),
                    getPrice: indexer.util.bcdiv(fixed(budget, decimals), fixed(wanted, decimals), 64),
                    giveTick: decimals === 8 && book % 17 === 0 ? null : 'GIVE',
                });
                const waitingModels = makers.map((maker) => ({
                    ...maker, giveRemaining: maker.giveAmount, getRemaining: maker.getAmount,
                }));
                const waitingOrders = waitingModels.map((maker) => order({
                    giveAmount: fixed(maker.giveAmount, decimals),
                    getAmount: fixed(maker.getAmount, decimals),
                    givePrice: indexer.util.bcdiv(fixed(maker.getAmount, decimals), fixed(maker.giveAmount, decimals), 64),
                    getPrice: indexer.util.bcdiv(fixed(maker.giveAmount, decimals), fixed(maker.getAmount, decimals), 64),
                    giveTick: 'GET', getTick: incoming.GIVE_TICK,
                }));
                const initialPayment = incomingModel.giveAmount;
                const initialStock = waitingModels.reduce((sum, maker) => sum + maker.giveAmount, 0n);
                let paidTotal = 0n;
                let receivedTotal = 0n;

                for(let fillIndex=0; fillIndex<waitingOrders.length; fillIndex++){
                    const expected = waitingFillModel(incomingModel, waitingModels[fillIndex]);
                    const remaining = {
                        GIVE_REMAINING: fixed(incomingModel.giveRemaining, decimals),
                        GET_REMAINING: fixed(incomingModel.getRemaining, decimals),
                    };
                    const actual = fill(match, incoming, waitingOrders[fillIndex], decimals, decimals, remaining);
                    const paid = fixedUnits(actual.give_amount, decimals);
                    const received = fixedUnits(actual.get_amount, decimals);
                    assert.deepStrictEqual({ paid, received }, expected,
                        `book ${book}, decimals ${decimals}, fill ${fillIndex}`);

                    incomingModel.giveRemaining -= paid;
                    incomingModel.getRemaining -= received;
                    waitingModels[fillIndex].giveRemaining -= received;
                    waitingModels[fillIndex].getRemaining -= paid;
                    paidTotal += paid;
                    receivedTotal += received;
                    assert.ok(incomingModel.giveRemaining >= 0n && incomingModel.getRemaining >= 0n);
                    assert.ok(waitingModels[fillIndex].giveRemaining >= 0n && waitingModels[fillIndex].getRemaining >= 0n);
                    assert.ok(paid * waitingModels[fillIndex].giveAmount >=
                        received * waitingModels[fillIndex].getAmount, 'waiting limit was not held');
                    assert.ok(paid * incomingModel.getAmount <=
                        received * incomingModel.giveAmount, 'incoming limit was not held');
                    assert.strictEqual(incomingModel.giveRemaining + paidTotal, initialPayment);
                    assert.strictEqual(receivedTotal + waitingModels.reduce((sum, maker) =>
                        sum + maker.giveRemaining, 0n), initialStock);
                }

                assert.strictEqual(incomingModel.getRemaining, 0n);
                const refund = incomingModel.giveRemaining;
                assert.strictEqual(paidTotal + refund, initialPayment, 'unspent incoming payment was not refunded');
            }
        }

        for(let sample=0; sample<500; sample++){
            const decimals = [0, 8, 18][sample % 3];
            const nativePayment = decimals === 8 && sample % 17 === 0;
            const incomingSale = sample % 2 === 0;
            const askUnits = random(997);
            const bidUnits = askUnits + random(991);
            const ask = fixed(askUnits, decimals);
            const bid = fixed(bidUnits, decimals);
            const paymentTick = nativePayment ? null : 'PAY';
            const sale = order({
                giveAmount: '1', getAmount: ask,
                givePrice: indexer.util.bcdiv(ask, '1', 64),
                getPrice: indexer.util.bcdiv('1', ask, 64),
                giveTick: 'NAME', getTick: paymentTick,
            });
            sale.GIVE_OWNERSHIP = 1;
            const buyer = order({
                giveAmount: bid, getAmount: '1',
                givePrice: indexer.util.bcdiv('1', bid, 64),
                getPrice: indexer.util.bcdiv(bid, '1', 64),
                giveTick: paymentTick, getTick: 'NAME',
            });
            buyer.GET_OWNERSHIP = 1;
            const incoming = incomingSale ? sale : buyer;
            const waiting = incomingSale ? buyer : sale;
            const actual = fill(match, incoming, waiting,
                incomingSale ? 0 : decimals, incomingSale ? decimals : 0);
            const nameMoved = fixedUnits(incomingSale ? actual.give_amount : actual.get_amount, 0);
            const paymentMoved = fixedUnits(incomingSale ? actual.get_amount : actual.give_amount, decimals);
            const buyerRefund = bidUnits - paymentMoved;

            assert.strictEqual(nameMoved, 1n, `ownership sample ${sample} did not move one name`);
            assert.strictEqual(paymentMoved, askUnits, `ownership sample ${sample} did not hold the GET cap`);
            assert.ok(paymentMoved <= bidUnits, `ownership sample ${sample} exceeded buyer GIVE`);
            assert.ok(buyerRefund >= 0n, `ownership sample ${sample} produced a negative refund`);
            assert.strictEqual(paymentMoved + buyerRefund, bidUnits,
                `ownership sample ${sample} did not conserve payment`);
            const nameHands = { seller: 1n, buyer: 0n };
            nameHands.seller -= nameMoved;
            nameHands.buyer += nameMoved;
            assert.deepStrictEqual(nameHands, { seller: 0n, buyer: 1n },
                `ownership sample ${sample} left the name in two hands`);
        }
    });
});
