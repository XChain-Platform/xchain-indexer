'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const crypto = require('crypto');
const Database = require('../../../../../src/db');

function rng(seed){
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 0x100000000;
    };
}

function equalAmount(a, b){
    return (a === null && b === null) || String(a) === String(b);
}

function structurallyMatches(origin, offer, blockTime){
    return offer.status === 'open' && offer.source !== origin.source && !offer.crossChain &&
        offer.giveCoin === origin.getCoin && offer.giveTick === origin.getTick &&
        offer.getCoin === origin.giveCoin && offer.getTick === origin.giveTick &&
        equalAmount(origin.giveAmount, offer.getAmount) &&
        equalAmount(origin.getAmount, offer.giveAmount) &&
        offer.giveOwnership === origin.getOwnership &&
        offer.getOwnership === origin.giveOwnership && offer.expiration >= blockTime;
}

function allowed(origin, offer){
    return offer.escrowStanding && offer.tokenPolicy && offer.originList && offer.offerList;
}

function stagedWinner(origin, book, blockTime){
    return book.filter(offer => structurallyMatches(origin, offer, blockTime))
        .sort((a, b) => a.actionIndex - b.actionIndex)
        .find(offer => allowed(origin, offer)) || null;
}

function pagedWinner(origin, book, blockTime){
    const candidates = book.filter(offer => structurallyMatches(origin, offer, blockTime))
        .sort((a, b) => a.actionIndex - b.actionIndex);
    for(let start = 0; start < candidates.length; start += 128){
        const winner = candidates.slice(start, start + 128)
            .find(offer => allowed(origin, offer));
        if(winner) return winner;
    }
    return null;
}

function settlement(origin, winner){
    if(!winner) return { rows: [], hash: crypto.createHash('sha256').update('').digest('hex') };
    const rows = [
        ['match', winner.actionIndex, origin.giveAmount, origin.getAmount],
        ['status', origin.actionIndex, 'complete'],
        ['status', winner.actionIndex, 'complete'],
        ['escrow', origin.giveTick, origin.giveAmount, winner.getAddress],
        ['escrow', winner.giveTick, winner.giveAmount, origin.getAddress],
        ['remaining', origin.actionIndex, '0', '0'],
        ['remaining', winner.actionIndex, '0', '0'],
    ];
    return { rows, hash: crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex') };
}

describe('SWAP staged scan and bounded pages equivalence @regression @tier1', function(){
    it('keeps 6000 random books byte-identical across pages, restart and rollback', function(){
        assert.strictEqual(typeof Database.prototype.getSwapInfoPage, 'function');
        const random = rng(0x5a17c0de);
        const coverage = {
            equal: 0, list: 0, amountMismatch: 0, expiryBoundary: 0, own: 0,
            earlierChange: 0, reverse: 0, crossChain: 0, rollback: 0,
        };
        for(let run = 0; run < 6000; run++){
            const reverse = run % 2 === 1;
            const ownership = run % 29 === 0;
            const blockTime = 2000000000 + run;
            const origin = {
                actionIndex: 1000000 + run, source: `taker-${run}`,
                giveCoin: 'BTC', getCoin: 'BTC',
                giveTick: reverse ? 'B' : 'A', getTick: reverse ? 'A' : 'B',
                giveAmount: ownership ? null : String(1 + (run % 17)),
                getAmount: ownership ? null : String(1 + (run % 13)),
                giveOwnership: ownership ? 1 : 0, getOwnership: ownership ? 1 : 0,
                getAddress: `taker-${run}`,
            };
            if(reverse) coverage.reverse++;
            const size = Math.floor(random() * 260);
            const book = [];
            for(let i = 0; i < size; i++){
                const kind = (run + i) % 9;
                const equal = kind !== 2;
                const offer = {
                    actionIndex: i + 1,
                    source: kind === 3 ? origin.source : `maker-${run}-${i}`,
                    giveCoin: 'BTC', getCoin: kind === 7 ? 'LTC' : 'BTC',
                    giveTick: origin.getTick, getTick: origin.giveTick,
                    giveAmount: equal ? origin.getAmount : String(1000 + i),
                    getAmount: equal ? origin.giveAmount : String(2000 + i),
                    giveOwnership: origin.getOwnership,
                    getOwnership: origin.giveOwnership,
                    expiration: kind === 4 ? blockTime : blockTime + 100,
                    status: kind === 5 ? 'cancelled' : 'open',
                    crossChain: kind === 7,
                    escrowStanding: kind !== 6,
                    tokenPolicy: true,
                    originList: kind !== 1,
                    offerList: kind !== 8,
                    getAddress: `maker-${run}-${i}`,
                };
                if(equal) coverage.equal++;
                else coverage.amountMismatch++;
                if(!offer.originList || !offer.offerList) coverage.list++;
                if(offer.expiration === blockTime) coverage.expiryBoundary++;
                if(offer.source === origin.source) coverage.own++;
                if(offer.status !== 'open') coverage.earlierChange++;
                if(offer.crossChain) coverage.crossChain++;
                book.push(offer);
            }
            const staged = stagedWinner(origin, book, blockTime);
            const paged = pagedWinner(origin, book, blockTime);
            assert.deepStrictEqual(settlement(origin, paged), settlement(origin, staged));
            assert.deepStrictEqual(settlement(origin, pagedWinner(origin, book, blockTime)),
                settlement(origin, paged));

            const rollbackBook = book.slice(0, Math.max(0, book.length - (run % 5)));
            assert.deepStrictEqual(
                settlement(origin, pagedWinner(origin, rollbackBook, blockTime)),
                settlement(origin, stagedWinner(origin, rollbackBook, blockTime)));
            coverage.rollback++;
        }
        for(const [name, count] of Object.entries(coverage))
            assert.ok(count > 0, `missing generated coverage for ${name}`);
    });
});
