'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const { finalizeOrders } = require('../../../../src/actions/coinpay/settle.js');

function permutations(values){
    if(values.length < 2) return [values.slice()];
    const result = [];
    for(let i = 0; i < values.length; i++){
        const rest = values.slice(0, i).concat(values.slice(i + 1));
        for(const tail of permutations(rest)) result.push([values[i], ...tail]);
    }
    return result;
}

function lateInterleavings(base, missed){
    let sequences = [base];
    for(const id of missed){
        const next = [];
        for(const sequence of sequences){
            const missAt = sequence.indexOf('miss:' + id);
            for(let at = missAt + 1; at <= sequence.length; at++){
                const copy = sequence.slice();
                copy.splice(at, 0, 'late:' + id);
                next.push(copy);
            }
        }
        sequences = next;
    }
    const unique = new Map(sequences.map((sequence) => [sequence.join(','), sequence]));
    return [...unique.values()];
}

function eventSequences(count, outcomes, close){
    const ids = Array.from({ length: count }, (_, i) => i);
    const result = [];
    for(const order of permutations(ids)){
        const ordered = order.map((id) => outcomes[id] + ':' + id);
        for(let closeAt = 0; closeAt <= ordered.length; closeAt++){
            const base = ordered.slice();
            base.splice(closeAt, 0, close);
            const missed = ids.filter((id) => outcomes[id] === 'miss');
            const matches = order.map((id) => 'match:' + id);
            for(const tail of lateInterleavings(base, missed))
                result.push(matches.concat(tail));
        }
    }
    return result;
}

function matchTerms(id, arrivalMask, priceMask){
    const arrival = (arrivalMask & (1 << id)) ? 'arriving' : 'waiting';
    const bid = (priceMask & (1 << id)) ? 2n : 1n;
    return { arrival, bid, coinAmount: arrival === 'waiting' ? bid : 1n };
}

function makeHarness(count, closeKind, arrivalMask, priceMask){
    const terms = Array.from({ length: count }, (_, id) => matchTerms(id, arrivalMask, priceMask));
    const state = {
        status: 'open', pending: new Set(), matched: new Map(),
        giveRemaining: 10n,
        getRemaining: terms.reduce((sum, item) => sum + item.coinAmount, 0n),
        escrow: 10n, seller: 0n, sweep: 0n,
        buyers: Array.from({ length: count }, () => 0n),
        paid: new Set(), missed: new Set(), releases: new Map(),
    };
    const sellerOrder = () => ({
        ACTION_INDEX: 10, SOURCE: 'seller', GIVE_TICK: 'TEST',
        GIVE_REMAINING: String(state.giveRemaining), GET_REMAINING: String(state.getRemaining),
        ORDER_STATUS: state.status, GIVE_OWNERSHIP: 0,
    });
    const coinOrder = (id) => ({
        ACTION_INDEX: 11 + id, SOURCE: 'buyer' + id, GIVE_TICK: null,
        GIVE_REMAINING: '1', GET_REMAINING: '1', ORDER_STATUS: 'open', GIVE_OWNERSHIP: 0,
    });
    const db = {
        async getOrderInfo(coin, actionIndex){ return actionIndex === 10 ? sellerOrder() : coinOrder(actionIndex - 11); },
        async createOrderStatus(actionIndex, orderActionIndex, status){
            if(orderActionIndex === 10) state.status = status;
        },
        async getPendingCoinpayObligationsByOrder(actionIndex){
            return actionIndex === 10 ? [...state.pending] : [];
        },
        async getOrderSweepDestination(){ return closeKind === 'sweep' ? 'sweep' : null; },
        async isActionAllowed(){ return true; },
    };
    const util = {
        bclte: (a, b) => BigInt(a) <= BigInt(b),
        bcgt: (a, b) => BigInt(a) > BigInt(b),
        bcsub: (a, b) => String(BigInt(a) - BigInt(b)),
        addAddressTicker() {},
    };
    return {
        state, sellerOrder, coinOrder, terms,
        handler: { config: { COIN: 'BTC', NETWORK: 'regtest' }, indexerDb: db, util },
    };
}

function credit(state, address, amount, key){
    assert.ok(!state.releases.has(key), 'duplicate release ' + key);
    state.releases.set(key, amount);
    if(address === 'seller') state.seller += amount;
    else if(address === 'sweep') state.sweep += amount;
    else state.buyers[Number(address.slice(5))] += amount;
}

function applyLedger(state, credits, escrows, key){
    for(const row of escrows) state.escrow += BigInt(row[1]);
    for(let i = 0; i < credits.length; i++) credit(state, credits[i][2], BigInt(credits[i][1]), key + ':' + i);
}

async function runSequence(count, closeKind, arrivalMask, priceMask, events){
    const { state, sellerOrder, coinOrder, terms, handler } =
        makeHarness(count, closeKind, arrivalMask, priceMask);
    for(const event of events){
        const [kind, idText] = event.split(':');
        const id = Number(idText);
        if(kind === 'match'){
            assert.strictEqual(state.status, 'open');
            assert.ok(!state.matched.has(id), 'duplicate match ' + id);
            const termsForBuyer = terms[id];
            state.matched.set(id, termsForBuyer);
            state.pending.add(id);
            state.giveRemaining -= 1n;
            state.getRemaining -= termsForBuyer.coinAmount;
            assert.ok(state.giveRemaining >= 0n && state.getRemaining >= 0n);
            continue;
        }
        if(kind === 'cancel' || kind === 'expire' || kind === 'sweep'){
            if(state.status !== 'open') continue;
            if(state.pending.size > 0) state.status = kind === 'expire' ? 'expiring' : 'cancelling';
            else {
                state.status = kind === 'expire' ? 'expired' : 'cancelled';
                const destination = kind === 'sweep' ? 'sweep' : 'seller';
                credit(state, destination, state.escrow, 'close');
                state.escrow = 0n;
            }
            continue;
        }
        if(kind === 'late') continue;
        if(!state.pending.has(id)) continue;
        state.pending.delete(id);
        if(kind === 'pay'){
            state.paid.add(id);
            state.escrow -= 1n;
            credit(state, 'buyer' + id, 1n, 'pay:' + id);
            const credits = [], escrows = [];
            await finalizeOrders.call(handler, { ACTION_INDEX: 100 + id, BLOCK_INDEX: 200, COIN: 'BTC' },
                sellerOrder(), coinOrder(id), credits, escrows);
            applyLedger(state, credits, escrows, 'final:' + id);
        } else {
            state.missed.add(id);
            state.escrow -= 1n;
            const destination = state.status === 'cancelling' && closeKind === 'sweep' ? 'sweep' : 'seller';
            credit(state, destination, 1n, 'miss:' + id);
            if((state.status === 'cancelling' || state.status === 'expiring') && state.pending.size === 0){
                state.status = state.status === 'cancelling' ? 'cancelled' : 'expired';
                credit(state, destination, state.giveRemaining, 'miss-final:' + id);
                state.escrow -= state.giveRemaining;
            }
        }
    }
    return state;
}

describe('ORDER native-payment event enumeration @regression @tier1', function () {
    it('conserves escrow through every payment, miss, close and late-payment ordering', async function () {
        let total = 0;
        const failures = [];
        for(let count = 1; count <= 3; count++){
            const outcomeMasks = 1 << count;
            const arrivalMasks = 1 << count;
            for(let arrival = 0; arrival < arrivalMasks; arrival++){
                for(let price = 0; price < arrivalMasks; price++){
                    for(let outcome = 0; outcome < outcomeMasks; outcome++){
                        const outcomes = Array.from({ length: count }, (_, i) => (outcome & (1 << i)) ? 'pay' : 'miss');
                        for(const closeKind of ['cancel', 'expire', 'sweep']){
                            for(const events of eventSequences(count, outcomes, closeKind)){
                                total++;
                                const state = await runSequence(count, closeKind, arrival, price, events);
                                const conserved = state.seller + state.sweep +
                                    state.buyers.reduce((sum, amount) => sum + amount, 0n) + state.escrow;
                                const paidDelivered = [...state.paid].every((id) => state.buyers[id] === 1n);
                                const pricesHeld = [...state.matched].every(([id, actual]) =>
                                    actual.coinAmount === matchTerms(id, arrival, price).coinAmount);
                                if(state.matched.size !== count || state.escrow !== 0n || conserved !== 10n ||
                                   !paidDelivered || !pricesHeld || state.getRemaining !== 0n ||
                                   !['complete', 'cancelled', 'expired'].includes(state.status)){
                                    failures.push({ count, arrival, price, outcomes, closeKind, events, state: {
                                        status: state.status, escrow: String(state.escrow), conserved: String(conserved),
                                        seller: String(state.seller), sweep: String(state.sweep),
                                        buyers: state.buyers.map(String), paid: [...state.paid], missed: [...state.missed],
                                    } });
                                }
                            }
                        }
                    }
                }
            }
        }
        console.log(`ORDER_TRANSITION_ENUMERATION sequences=${total} failures=${failures.length}`);
        if(failures.length > 0)
            assert.fail(`${failures.length} sequence(s) failed: ${JSON.stringify(failures.slice(0, 5))}`);
    });
});
