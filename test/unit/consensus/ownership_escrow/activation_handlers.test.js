// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData } = require('../../../fixtures/mocks');
const { stubGate } = require('../../../helpers/gate_modules.js');
const gate = require('../../../../src/consensus/ownership_escrow_gate.js');
const activation = require('../../../../src/consensus/ownership_escrow_plan.js');
const rederive = require('../../../../src/db/rollback/rederive.js');
const Coinpay = require('../../../../src/actions/coinpay/index.js');
const { settleOrderLeg } = require('../../../../src/actions/cross_settle/settle_leg.js');
const model = require('./market_model.js');

const HOLDER_GATE = 'ownership_escrow_holder_activation.OWNERSHIP_ESCROW_HOLDER_ACTIVATION';
const ACTIVATION = 500;
const TIME = 1700000000;

function armAt(height){
    stubGate(sinon, HOLDER_GATE).callsFake((key, network, coin, h) => Number(h) >= height);
}

async function reconcile(m, block = ACTIVATION){
    const ctx = model.marketActions(m);
    ctx.result = await activation.reconcileOwnershipEscrowAtActivation(
        ctx.actions, ctx.db, ctx.actions.config, block, TIME);
    return ctx;
}

function offerOf(m, idx){
    const o = m.offers.get(idx);
    return { ACTION_INDEX: idx, GIVE_TICK: o.GIVE_TICK, GIVE_OWNERSHIP: 1, SOURCE: o.SOURCE };
}

function settles(ctx, m, idx){
    return gate.canSettleOffer(ctx.db, ctx.actions.config,
        { BLOCK_INDEX: ACTIVATION, ACTION_INDEX: null }, offerOf(m, idx), null);
}

describe('ownership escrow activation through the real expiry handlers @regression @tier2', function () {
    beforeEach(() => armAt(ACTIVATION));
    afterEach(() => sinon.restore());

    it('touches nothing on the block before or after the activation block', async function () {
        const m = model.newMarket();
        model.addOffer(m, 'dispenser', 40);
        model.addOffer(m, 'dispenser', 60);
        for(const block of [ACTIVATION - 1, ACTIVATION + 1]){
            const ctx = model.marketActions(m);
            const read = sinon.spy(ctx.db, 'getLiveOwnershipOffers');
            const result = await activation.reconcileOwnershipEscrowAtActivation(
                ctx.actions, ctx.db, ctx.actions.config, block, TIME);
            assert.strictEqual(result, null);
            sinon.assert.notCalled(read);
            sinon.assert.notCalled(ctx.actions.processAction);
        }
        assert.strictEqual(m.offers.get(60).status, 'open');
    });

    it('stamps a sole live dispenser whose gate a legacy cancel left empty', async function () {
        const m = model.newMarket();
        model.addOffer(m, 'dispenser', 50);
        const before = model.marketActions(m);
        assert.strictEqual(await settles(before, m, 50), false);
        const ctx = await reconcile(m);
        assert.strictEqual(m.gate.get('OWN'), 50);
        assert.strictEqual(await settles(ctx, m, 50), true);
        sinon.assert.notCalled(ctx.actions.processAction);
    });

    it('expires a second live dispenser before the block can pay it', async function () {
        const m = model.newMarket();
        model.addOffer(m, 'dispenser', 40);
        model.addOffer(m, 'dispenser', 60);
        m.gate.set('OWN', 60);
        const ctx = await reconcile(m);
        assert.deepStrictEqual(ctx.injected, [['DISPENSER_EXPIRE', 60]]);
        assert.strictEqual(m.offers.get(60).status, 'expired');
        assert.strictEqual(m.gate.get('OWN'), 40);
        assert.strictEqual(await settles(ctx, m, 60), false);
        assert.strictEqual(await settles(ctx, m, 40), true);
    });

    it('never hands the gate to an offer whose seller no longer owns the token', async function () {
        const m = model.newMarket();
        model.addOffer(m, 'swap', 10, { SOURCE: model.STRANGER });
        model.addOffer(m, 'dispenser', 20);
        const ctx = await reconcile(m);
        assert.deepStrictEqual(ctx.injected, [['SWAP_EXPIRE', 10]]);
        assert.strictEqual(m.offers.get(10).status, 'expired');
        assert.strictEqual(m.gate.get('OWN'), 20);
    });
});

describe('ownership escrow activation with pending payments @regression @tier2', function () {
    beforeEach(() => armAt(ACTIVATION));
    afterEach(() => sinon.restore());

    it('keeps the holder order and its unpaid COINPAY payable, and expires the other offer', async function () {
        const m = model.newMarket();
        model.addOffer(m, 'dispenser', 5);
        model.addOffer(m, 'order', 10);
        model.addObligation(m, 15, 10);
        const ctx = await reconcile(m);
        assert.deepStrictEqual(ctx.injected, [['DISPENSER_EXPIRE', 5]]);
        assert.strictEqual(m.gate.get('OWN'), 10);
        assert.strictEqual(m.obligations.get(15).status, 'pending_coinpay');

        const coinpay = new Coinpay(ctx.actions);
        const transfer = sinon.stub(ctx.actions.util, 'transferTokenOwnership').resolves();
        const payment = createBaseData({ ACTION: 'COINPAY', FORMAT: 0, ACTION_INDEX: 900,
            BLOCK_INDEX: ACTIVATION, BLOCK_TIME: TIME, COIN_DESTINATION: model.OWNER,
            COIN_AMOUNT: '1' });
        await coinpay.parse(['0', '15'], payment, null);
        assert.strictEqual(payment.STATUS, 'valid');
        assert.strictEqual(m.obligations.get(15).status, 'fulfilled');
        sinon.assert.calledWith(transfer, sinon.match.any, sinon.match.any, sinon.match.any, 'OWN', model.OWNER, model.BUYER);
    });

    it('expires a losing order\'s unpaid COINPAY obligation before the order, so no later payment settles', async function () {
        const m = model.newMarket();
        model.addOffer(m, 'order', 10, { GET_COIN: 'LTC' });
        m.crossChain.push({ offer_action_index: 10, commitment_index: 'm-10', commitment_type: 'cross_chain' });
        model.addOffer(m, 'order', 30);
        model.addObligation(m, 35, 30);
        m.gate.set('OWN', 30);
        const ctx = await reconcile(m);
        assert.deepStrictEqual(ctx.injected, [['COINPAY_EXPIRE', 35], ['ORDER_EXPIRE', 30]]);
        assert.strictEqual(m.obligations.get(35).status, 'expired');
        assert.strictEqual(m.offers.get(30).status, 'expired');
        assert.strictEqual(m.gate.get('OWN'), 10);
        const coinpay = new Coinpay(ctx.actions);
        const transfer = sinon.stub(ctx.actions.util, 'transferTokenOwnership').resolves();
        const payment = createBaseData({ ACTION: 'COINPAY', FORMAT: 0, ACTION_INDEX: 901,
            BLOCK_INDEX: ACTIVATION, BLOCK_TIME: TIME, COIN_DESTINATION: model.OWNER,
            COIN_AMOUNT: '1' });
        await coinpay.parse(['0', '35'], payment, null);
        sinon.assert.notCalled(transfer);
        sinon.assert.calledWith(ctx.db.deleteActionIndex, 901);
    });

    it('finishes a cancelling losing order through its last COINPAY expiry without moving ownership', async function () {
        const m = model.newMarket();
        model.addOffer(m, 'order', 10, { GET_COIN: 'LTC' });
        m.crossChain.push({ offer_action_index: 10, commitment_index: 'm-10', commitment_type: 'cross_chain' });
        model.addOffer(m, 'order', 30, { status: 'cancelling' });
        model.addObligation(m, 35, 30);
        m.gate.set('OWN', 30);
        const ctx = model.marketActions(m);
        ctx.db.getOrderSweepDestination = async () => model.STRANGER;
        const transfer = sinon.stub(ctx.actions.util, 'transferTokenOwnership').resolves();
        await activation.reconcileOwnershipEscrowAtActivation(ctx.actions, ctx.db, ctx.actions.config, ACTIVATION, TIME);
        assert.deepStrictEqual(ctx.injected, [['COINPAY_EXPIRE', 35]]);
        assert.strictEqual(m.offers.get(30).status, 'cancelled');
        sinon.assert.notCalled(transfer);
        assert.strictEqual(m.gate.get('OWN'), 10);
    });
});

describe('ownership escrow activation and cross-chain legs @regression @tier2', function () {
    beforeEach(() => armAt(ACTIVATION));
    afterEach(() => sinon.restore());

    function crossLeg(idx){
        return { isA: true, localActionIndex: idx, localKind: 'order', giveTick: 'OWN', giveAmount: '1',
            getAmount: '1', getTick: 'LTC', giveOwnership: 1, payoutAddr: model.BUYER, counterpartyCoin: 'LTC' };
    }

    function legHandler(ctx){
        return { indexerDb: ctx.db, util: ctx.actions.util, mapper: ctx.actions.mapper,
            config: ctx.actions.config, actions: ctx.actions };
    }

    it('delivers the committed cross-chain holder and records a no-op for an expired cross-chain loser', async function () {
        const m = model.newMarket();
        model.addOffer(m, 'order', 20, { GET_COIN: 'LTC' });
        model.addOffer(m, 'order', 30, { GET_COIN: 'LTC' });
        m.crossChain.push({ offer_action_index: 30, commitment_index: 'm-30', commitment_type: 'cross_chain' });
        const ctx = await reconcile(m);
        assert.deepStrictEqual(ctx.injected, [['ORDER_EXPIRE', 20]]);
        const transfer = sinon.stub(ctx.actions.util, 'transferTokenOwnership').resolves();
        const handler = legHandler(ctx);
        await settleOrderLeg.call(handler, { BLOCK_INDEX: ACTIVATION + 1 }, { match_id: 'm-20' }, 'BTC',
            crossLeg(20), await ctx.db.getOrderInfo('LTC', 20));
        sinon.assert.notCalled(transfer);
        sinon.assert.calledWith(ctx.db.recordCrossChainSettlement, sinon.match.any, { match_id: 'm-20' }, 20);
        await settleOrderLeg.call(handler, { BLOCK_INDEX: ACTIVATION + 1 }, { match_id: 'm-30' }, 'BTC',
            crossLeg(30), await ctx.db.getOrderInfo('LTC', 30));
        sinon.assert.calledOnce(transfer);
        assert.strictEqual(transfer.firstCall.args[5], model.BUYER);
    });

    it('keeps the gate with the owner when a cross-chain match names an offer whose seller no longer owns the tick', async function () {
        const m = model.newMarket();
        model.addOffer(m, 'order', 20, { GET_COIN: 'LTC', SOURCE: model.STRANGER });
        model.addOffer(m, 'dispenser', 30);
        m.crossChain.push({ offer_action_index: 20, commitment_index: 'm-20', commitment_type: 'cross_chain' });
        const ctx = await reconcile(m);
        assert.deepStrictEqual(ctx.injected, [['ORDER_EXPIRE', 20]]);
        assert.strictEqual(m.gate.get('OWN'), 30);
        assert.strictEqual(m.offers.get(30).status, 'open');
    });
});

describe('ownership escrow activation and the rollback re-derive @regression @tier2', function () {
    beforeEach(() => armAt(ACTIVATION));
    afterEach(() => sinon.restore());

    it('clears a gate that no live offer holds', async function () {
        const m = model.newMarket();
        m.gate.set('OWN', 33);
        await reconcile(m);
        assert.strictEqual(m.gate.get('OWN'), null);
    });

    it('leaves the rollback re-derive on the holder the forward pass chose', async function () {
        const m = model.newMarket();
        model.addOffer(m, 'dispenser', 5);
        model.addOffer(m, 'order', 10);
        model.addObligation(m, 15, 10);
        const ctx = await reconcile(m);
        const forward = m.gate.get('OWN');
        m.gate.set('OWN', null);
        await rederive.rederiveTokenEscrow(ctx.db);
        assert.strictEqual(m.gate.get('OWN'), forward);
        assert.strictEqual(forward, 10);
    });
});
