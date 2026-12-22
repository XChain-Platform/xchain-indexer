// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

// A small in-memory ownership market behind the mock database, so the real expiry,
// COINPAY and CROSS_SETTLE handlers can run against one shared state. The escrow
// re-derive SQL is answered with the rule its own comment states: a tick's gate is the
// lowest live GIVE_OWNERSHIP offer, or NULL when none is live.

const sinon = require('sinon');
const { createMockIndexer } = require('../../../fixtures/mocks');

const OWNER = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH';
const BUYER = 'mjrCrhL4qjKo1oGYJb78Lp8GoBiF6yFTZM';
const STRANGER = 'n4VQ5YdHf7hLQ2gWQYYrcxoE5B7nWuDFNF';

const HANDLERS = {
    ORDER_EXPIRE: require('../../../../src/actions/order_expire/index.js'),
    SWAP_EXPIRE: require('../../../../src/actions/swap_expire/index.js'),
    DISPENSER_EXPIRE: require('../../../../src/actions/dispenser_expire/index.js'),
    COINPAY_EXPIRE: require('../../../../src/actions/coinpay_expire.js'),
};

function newMarket(){
    return { gate: new Map(), owner: new Map([['OWN', OWNER]]), offers: new Map(),
        buyers: new Map(), obligations: new Map(), crossChain: [], next: 5000 };
}

function addOffer(m, kind, idx, extra = {}){
    m.offers.set(idx, Object.assign({ kind, ACTION_INDEX: idx, SOURCE: OWNER, GIVE_TICK: 'OWN',
        GIVE_OWNERSHIP: 1, GET_COIN: 'BTC', status: 'open' }, extra));
}

// An unpaid native-coin match against ownership order `order`, numbered `idx`
function addObligation(m, idx, order){
    m.buyers.set(idx - 1, { ACTION_INDEX: idx - 1, SOURCE: BUYER, GET_ADDRESS: BUYER, GIVE_TICK: null,
        GIVE_OWNERSHIP: 0, GET_COIN: 'BTC', ORDER_STATUS: 'open', GIVE_REMAINING: '1',
        GET_REMAINING: '1' });
    m.obligations.set(idx, { idx, order, buyer: idx - 1, status: 'pending_coinpay' });
}

function isLive(o){
    let statuses = o.kind === 'dispenser' ? ['open', 'cancelling'] : ['open', 'cancelling', 'expiring'];
    return statuses.includes(o.status);
}

function liveOffers(m){
    return [...m.offers.values()].filter(isLive).sort((a, b) => a.ACTION_INDEX - b.ACTION_INDEX);
}

function info(o){
    let row = { ACTION_INDEX: o.ACTION_INDEX, SOURCE: o.SOURCE, GIVE_TICK: o.GIVE_TICK,
        GIVE_OWNERSHIP: o.GIVE_OWNERSHIP, GET_COIN: o.GET_COIN, GET_ADDRESS: o.SOURCE,
        GIVE_REMAINING: o.kind === 'dispenser' ? '0' : null, GIVE_AMOUNT: null };
    row[{ order: 'ORDER_STATUS', swap: 'SWAP_STATUS', dispenser: 'DISPENSER_STATUS' }[o.kind]] = o.status;
    return row;
}

function reader(m, kind){
    return async (coin, idx) => {
        let o = m.offers.get(Number(idx));
        if(o && o.kind === kind) return info(o);
        if(kind === 'order' && m.buyers.has(Number(idx))) return Object.assign({}, m.buyers.get(Number(idx)));
        return false;
    };
}

function statusWriter(m){
    return async (actionIndex, idx, status) => {
        let o = m.offers.get(Number(idx));
        if(o) o.status = status;
    };
}

function wireOffers(db, m){
    db.getLiveOwnershipOffers = async () => liveOffers(m).map(o => ({ tick: o.GIVE_TICK,
        offer_type: o.kind, action_index: o.ACTION_INDEX }));
    db.getPendingOwnershipCoinpayCommitments = async () => [...m.obligations.values()]
        .filter(ob => ob.status === 'pending_coinpay')
        .map(ob => ({ tick: 'OWN', offer_action_index: ob.order, commitment_index: String(ob.idx),
            commitment_type: 'coinpay' }));
    db.getPendingOwnershipCrossChainCommitments = async () => m.crossChain.slice();
    db.getOrderInfo = reader(m, 'order');
    db.getSwapInfo = reader(m, 'swap');
    db.getDispenserInfo = reader(m, 'dispenser');
    db.createOrderStatus = statusWriter(m);
    db.createSwapStatus = statusWriter(m);
    db.createDispenserStatus = statusWriter(m);
    db.createActionIndex = async () => ++m.next;
    db.getTokenInfo = async (tick) => ({ TICK: tick, OWNER: m.owner.get(tick) });
    db.getOrderSweepDestination = async () => null;
    db.recordCrossChainSettlement = sinon.stub().resolves();
    db.recordCrossChainOrderFill = sinon.stub().resolves();
    db.getOrderAmountsRemaining = async () => ['0', '0'];
}

function wireObligations(db, m){
    db.getPendingCoinpayObligationsByOrder = async (idx) => [...m.obligations.values()]
        .filter(ob => ob.order === Number(idx) && ob.status === 'pending_coinpay')
        .map(ob => Number(ob.idx));
    db.getCoinpayObligationInfo = async (idx) => {
        let ob = m.obligations.get(Number(idx));
        return ob ? { ACTION_INDEX: ob.idx, COINPAY_STATUS: ob.status, EXPIRATION: 9e12,
            COIN_AMOUNT: '1', PAYEE_ADDRESS: OWNER } : null;
    };
    db.createCoinpayStatus = async (a, idx, status) => {
        let ob = m.obligations.get(Number(idx));
        if(ob) ob.status = status;
    };
    db.getOrderMatchOrders = async (idx) => {
        let ob = m.obligations.get(Number(idx));
        return ob ? { give_action_index: ob.buyer, get_action_index: ob.order } : false;
    };
    db.getOrderMatchAmounts = async (idx) => {
        let ob = m.obligations.get(Number(idx));
        return ob ? { get_action_index: ob.order, give_amount: '1', get_amount: '1' } : null;
    };
    db.updateOrderMatchStatus = sinon.stub().resolves();
}

function rederiveQuery(m){
    return async (sql, args) => {
        let text = String(sql).trim();
        if(/^SELECT DISTINCT tk\.tick/.test(text)){
            let ticks = new Set(liveOffers(m).map(o => o.GIVE_TICK));
            for(let [tick, holder] of m.gate) if(holder !== null) ticks.add(tick);
            return [...ticks].map(tick => ({ tick }));
        }
        if(/^SELECT o\.action_index FROM orders/.test(text)){
            let live = liveOffers(m).filter(o => o.GIVE_TICK === args[0]);
            return live.length ? [{ action_index: live[0].ACTION_INDEX }] : [];
        }
        if(/^UPDATE tokens SET escrow_action_index=\?/.test(text))
            m.gate.set(args[1], args[0] === null ? null : Number(args[0]));
        return [];
    };
}

function wireGate(db, m){
    db.getTokenEscrow = async (tick) => (m.gate.has(tick) ? m.gate.get(tick) : null);
    db.setTokenEscrow = async (tick, idx) => { m.gate.set(tick, Number(idx)); };
    db.clearTokenEscrow = async (tick, expected) => {
        if(expected === undefined || expected === null || m.gate.get(tick) === Number(expected))
            m.gate.set(tick, null);
    };
    db.doQuery = rederiveQuery(m);
}

// The mock indexer wired to `m`, with processAction dispatching to the real handlers
function marketActions(m){
    const indexer = createMockIndexer();
    const db = indexer.indexerDb;
    wireOffers(db, m);
    wireObligations(db, m);
    wireGate(db, m);
    const injected = [];
    const actions = { config: indexer.config, util: indexer.util, mapper: indexer.mapper,
        decoderDb: indexer.decoderDb, indexerDb: db, protocolChanges: indexer.protocolChanges };
    actions.processAction = sinon.spy(async (name, params, data) => {
        injected.push([name, Number(data['ACTION_INDEX'])]);
        return await new HANDLERS[name](actions).parse(params, data, null);
    });
    return { actions, db, injected };
}

module.exports = { OWNER, BUYER, STRANGER, newMarket, addOffer, addObligation, liveOffers, marketActions };
