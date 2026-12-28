'use strict';

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const crypto = require('crypto');
const Utility = require('../../../../src/utility.js');
const { matchPriceKey } = require('../../../../src/db/orders/order_rows.js');
const OrderMatch = require('../../../../src/actions/order_match/index.js');

function seeded(seed){
    let state = seed >>> 0;
    return function next(){
        state += 0x6D2B79F5;
        let value = state;
        value = Math.imul(value ^ (value >>> 15), value | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

function amount(random){
    let integerDigits = 1 + Math.floor(random() * 42);
    let fractionDigits = Math.floor(random() * 19);
    let integer = '';
    for(let i = 0; i < integerDigits; i++)
        integer += String(Math.floor(random() * 10));
    integer = integer.replace(/^0+/, '') || '0';
    let fraction = '';
    for(let i = 0; i < fractionDigits; i++)
        fraction += String(Math.floor(random() * 10));
    let value = fractionDigits > 0 ? integer + '.' + fraction : integer;
    if(!/[1-9]/.test(value)) value = '1';
    return value;
}

function smallAmount(random, decimals){
    let units = 1 + Math.floor(random() * 100000);
    if(decimals === 0) return String(units);
    let text = String(units).padStart(decimals + 1, '0');
    return text.slice(0, -decimals) + '.' + text.slice(-decimals);
}

function selected(util, taker, offers, keyed){
    let threshold = matchPriceKey(util, taker.GET_AMOUNT, taker.GIVE_AMOUNT);
    let rows = offers.filter(offer => {
        if(!offer.pair || !offer.open || offer.own || offer.expired || offer.rolledBack) return false;
        if(keyed)
            return taker.priceCross ? offer.key >= threshold : offer.key <= threshold;
        return taker.priceCross
            ? !util.bcgt(taker.GIVE_PRICE, offer.GET_PRICE)
            : !util.bcgt(offer.GET_PRICE, taker.GIVE_PRICE);
    });
    rows.sort((a, b) => {
        let price = keyed
            ? (a.key > b.key ? -1 : (a.key < b.key ? 1 : 0))
            : (util.bcgt(a.GET_PRICE, b.GET_PRICE) ? -1 :
                (util.bclt(a.GET_PRICE, b.GET_PRICE) ? 1 : 0));
        if(price !== 0) return price;
        return taker.oldestFirst ? a.ACTION_INDEX - b.ACTION_INDEX :
            b.ACTION_INDEX - a.ACTION_INDEX;
    });
    return rows;
}

function settleBook(util, taker, offers, keyed){
    let running = {
        GIVE_REMAINING: taker.GIVE_AMOUNT,
        GET_REMAINING: taker.GET_AMOUNT,
    };
    let records = [];
    let handler = { util, config: { COIN_DECIMALS: 8 } };
    for(let offer of selected(util, taker, offers, keyed)){
        if(!offer.policyAllowed) continue;
        if(util.bclte(running.GIVE_REMAINING, 0) || util.bclte(running.GET_REMAINING, 0)) break;
        let fill = OrderMatch.prototype.computeFillAmounts.call(handler, taker, offer, running, {
            giveTokenInfo: { DECIMALS: taker.giveDecimals },
            getTokenInfo: { DECIMALS: taker.getDecimals },
        });
        if(util.bclte(fill.give_amount, 0) || util.bclte(fill.get_amount, 0)) continue;
        running.GIVE_REMAINING = util.bcsub(running.GIVE_REMAINING, fill.give_amount, 64);
        running.GET_REMAINING = util.bcsub(running.GET_REMAINING, fill.get_amount, 64);
        let makerGive = util.bcsub(offer.GIVE_REMAINING, fill.get_amount, 64);
        let makerGet = util.bcsub(offer.GET_REMAINING, fill.give_amount, 64);
        let record = {
            action: offer.ACTION_INDEX,
            give: util.bcstr(fill.give_amount),
            get: util.bcstr(fill.get_amount),
            takerGiveRemaining: util.bcstr(running.GIVE_REMAINING),
            takerGetRemaining: util.bcstr(running.GET_REMAINING),
            makerStatus: util.bclte(makerGive, 0) || util.bclte(makerGet, 0) ? 'complete' : 'open',
            takerStatus: util.bclte(running.GIVE_REMAINING, 0) || util.bclte(running.GET_REMAINING, 0) ? 'complete' : 'open',
        };
        record.hash = crypto.createHash('sha256').update(JSON.stringify(record)).digest('hex');
        records.push(record);
    }
    return records;
}

describe('ORDER match price key @regression @tier1', function(){
    const util = new Utility({ COIN: 'BTC', NETWORK: 'regtest' });

    it('has identical ordering and crossing decisions for 6000 random price pairs', function(){
        const random = seeded(0xC70D1226);
        let differences = 0;
        for(let sample = 0; sample < 6000; sample++){
            let aGive = amount(random);
            let aGet = amount(random);
            let bGive = sample % 13 === 0 ? aGive : amount(random);
            let bGet = sample % 13 === 0 ? aGet : amount(random);
            let aPrice = util.getPrice(aGive, aGet);
            let bPrice = util.getPrice(bGive, bGet);
            let aKey = matchPriceKey(util, aGive, aGet);
            let bKey = matchPriceKey(util, bGive, bGet);
            assert.strictEqual(aKey.length, 320);
            assert.strictEqual(bKey.length, 320);
            let arithmetic = util.bcgt(aPrice, bPrice) ? 1 : (util.bclt(aPrice, bPrice) ? -1 : 0);
            let keyed = aKey > bKey ? 1 : (aKey < bKey ? -1 : 0);
            if(arithmetic !== keyed) differences++;
        }
        assert.strictEqual(differences, 0);
    });

    it('maps ownership amounts and the minimum representable quantity deterministically', function(){
        assert.strictEqual(matchPriceKey(util, null, '2', true, false),
            matchPriceKey(util, '1', '2', false, false));
        assert.strictEqual(matchPriceKey(util, '2', null, false, true),
            matchPriceKey(util, '2', '1', false, false));
        assert.ok(matchPriceKey(util, '0.000000000000000001', '1') <
            matchPriceKey(util, '1', '1'));
        assert.strictEqual(matchPriceKey(util, null, null), ''.padStart(320, '0'));
    });

    it('matches legacy and second-indexer records in 3000 random books', function(){
        const random = seeded(0x51A7E122);
        const secondIndexerUtil = new Utility({ COIN: 'BTC', NETWORK: 'regtest' });
        let differences = 0;
        for(let sample = 0; sample < 3000; sample++){
            let giveDecimals = sample % 11 === 0 ? 0 : Math.floor(random() * 9);
            let getDecimals = sample % 17 === 0 ? 0 : Math.floor(random() * 9);
            let give = smallAmount(random, giveDecimals);
            let get = smallAmount(random, getDecimals);
            let taker = {
                ACTION_INDEX: 900000 + sample,
                GIVE_AMOUNT: give,
                GET_AMOUNT: get,
                GIVE_PRICE: util.getPrice(get, give),
                GET_PRICE: util.getPrice(give, get),
                giveDecimals,
                getDecimals,
                priceCross: sample % 2 === 0,
                oldestFirst: sample % 3 !== 0,
            };
            let offers = [];
            for(let i = 0; i < 18; i++){
                let makerGive = i % 7 === 0 ? get : smallAmount(random, getDecimals);
                let makerGet = i % 7 === 0 ? give : smallAmount(random, giveDecimals);
                offers.push({
                    ACTION_INDEX: sample * 20 + i + 1,
                    GIVE_AMOUNT: makerGive,
                    GET_AMOUNT: makerGet,
                    GIVE_REMAINING: makerGive,
                    GET_REMAINING: makerGet,
                    GIVE_PRICE: util.getPrice(makerGet, makerGive),
                    GET_PRICE: util.getPrice(makerGive, makerGet),
                    key: matchPriceKey(util, makerGive, makerGet),
                    pair: i % 13 !== 0,
                    open: i % 11 !== 0,
                    own: i % 17 === 0,
                    expired: i % 19 === 0,
                    rolledBack: sample % 23 === 0 && i === 9,
                    policyAllowed: i % 5 !== 0,
                    blockIndex: i % 4 === 0 ? 700000 : 699999 - i,
                });
            }
            let before = settleBook(util, taker, offers, false);
            let after = settleBook(util, taker, offers, true);
            let secondIndexer = settleBook(secondIndexerUtil, taker, offers, true);
            if(JSON.stringify(before) !== JSON.stringify(after) ||
               JSON.stringify(after) !== JSON.stringify(secondIndexer)) differences++;
        }
        assert.strictEqual(differences, 0);
    });
});
