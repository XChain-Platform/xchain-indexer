// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const sinon = require('sinon');
const gate = require('../../../../src/consensus/ownership_escrow_gate.js');
const activation = require('../../../../src/consensus/ownership_escrow_plan.js');
const rederive = require('../../../../src/db/rollback/rederive.js');

function offer(type, actionIndex, tick='TICK'){
    return { tick, offer_type: type, action_index: actionIndex };
}

function commitment(actionIndex, commitmentIndex, type='coinpay'){
    return { offer_action_index: actionIndex, commitment_index: commitmentIndex,
        commitment_type: type };
}

function activationDb(offers, commitments){
    return {
        getLiveOwnershipOffers: sinon.stub().resolves(offers),
        getPendingOwnershipCoinpayCommitments: sinon.stub().resolves(
            commitments.filter(row => row.commitment_type === 'coinpay')),
        getPendingOwnershipCrossChainCommitments: sinon.stub().resolves(
            commitments.filter(row => row.commitment_type === 'cross_chain')),
        createActionIndex: sinon.stub().resolves(900),
        setTokenEscrow: sinon.stub().resolves(),
        createOrderStatus: sinon.stub().resolves(),
        createSwapStatus: sinon.stub().resolves(),
        createDispenserStatus: sinon.stub().resolves(),
        getTokenInfo: sinon.stub().resolves({ OWNER: 'owner' }),
        getOrderInfo: sinon.stub().resolves({ SOURCE: 'owner', ORDER_STATUS: 'open' }),
        getSwapInfo: sinon.stub().resolves({ SOURCE: 'owner', SWAP_STATUS: 'open' }),
        getDispenserInfo: sinon.stub().resolves({ SOURCE: 'owner', DISPENSER_STATUS: 'open' }),
        getPendingCoinpayObligationsByOrder: sinon.stub().callsFake(async (index) =>
            commitments.filter(row => row.commitment_type === 'coinpay' &&
                row.offer_action_index === index).map(row => Number(row.commitment_index))),
        doQuery: sinon.stub().resolves([])
    };
}

function activationActions(){
    return { processAction: sinon.stub().resolves() };
}

describe('ownership escrow activation @regression @tier1', function () {
    afterEach(() => sinon.restore());

    it('counts both live-offer conflicts and multi-commitment ticks', function () {
        let offers = [offer('order', 10, 'A'), offer('swap', 20, 'A'), offer('order', 30, 'B')];
        let commitments = [commitment(10, 100), commitment(20, 'match-2', 'cross_chain')];
        assert.deepStrictEqual(activation.auditOwnershipEscrow(offers, commitments), {
            live_ownership_ticks: 2,
            ticks_with_several_live_offers: 1,
            ticks_with_multiple_pending_commitments: 1,
            non_owner_live_offers: 0,
            ambiguous_pending_commitments: 0
        });
    });

    it('counts non-owner offers and ambiguous native commitments', function () {
        let ambiguous = commitment(10, 100);
        ambiguous.ambiguous_role = true;
        let counts = activation.auditOwnershipEscrow(
            [offer('order', 10), offer('swap', 20)], [ambiguous],
            row => row.action_index === 10);
        assert.strictEqual(counts.non_owner_live_offers, 1);
        assert.strictEqual(counts.ambiguous_pending_commitments, 1);
    });

    it('selects a committed offer, then the lowest action index without one', function () {
        let offers = [offer('order', 10, 'A'), offer('swap', 20, 'A'),
            offer('order', 40, 'B'), offer('dispenser', 30, 'B')];
        let plan = activation.buildOwnershipEscrowPlan(offers,
            [commitment(10, 100), commitment(20, 'match-20', 'cross_chain')]);
        assert.strictEqual(plan[0].holder.action_index, 10);
        assert.strictEqual(plan[1].holder.action_index, 30);
    });

    it('fails closed on an ambiguous pending payment before changing a gate', async function () {
        let ambiguous = commitment(10, 100);
        ambiguous.ambiguous_role = true;
        let db = activationDb([offer('order', 10)], [ambiguous]);
        let actions = activationActions();
        sinon.stub(gate, 'isActivationBlock').returns(true);
        await assert.rejects(
            activation.reconcileOwnershipEscrowAtActivation(
                actions, db, { NETWORK: 'mainnet', COIN: 'BTC' }, 100, 1000),
            /ambiguous pending payment commitment/);
        sinon.assert.notCalled(db.setTokenEscrow);
        sinon.assert.notCalled(actions.processAction);
    });

    it('does no reads or writes outside the activation block', async function () {
        let db = activationDb([offer('order', 10)], []);
        let actions = activationActions();
        sinon.stub(gate, 'isActivationBlock').returns(false);
        let result = await activation.reconcileOwnershipEscrowAtActivation(
            actions, db, { NETWORK: 'mainnet', COIN: 'BTC' }, 100, 1000);
        assert.strictEqual(result, null);
        sinon.assert.notCalled(db.getLiveOwnershipOffers);
        sinon.assert.notCalled(db.setTokenEscrow);
        sinon.assert.notCalled(db.doQuery);
        sinon.assert.notCalled(actions.processAction);
    });

    it('stamps a sole legacy offer before transactions can settle it', async function () {
        let db = activationDb([offer('dispenser', 50)], []);
        let actions = activationActions();
        sinon.stub(gate, 'isActivationBlock').returns(true);
        await activation.reconcileOwnershipEscrowAtActivation(
            actions, db, { NETWORK: 'mainnet', COIN: 'BTC' }, 100, 1000);
        sinon.assert.calledWithExactly(db.setTokenEscrow, 'TICK', 50);
        sinon.assert.notCalled(actions.processAction);
    });

    it('keeps the first committed offer and expires every other live offer', async function () {
        let offers = [offer('order', 30), offer('swap', 20), offer('dispenser', 10)];
        let db = activationDb(offers, [commitment(30, 300), commitment(20, 200)]);
        let actions = activationActions();
        sinon.stub(gate, 'isActivationBlock').returns(true);
        await activation.reconcileOwnershipEscrowAtActivation(
            actions, db, { NETWORK: 'mainnet', COIN: 'BTC' }, 100, 1000);
        sinon.assert.calledWithExactly(db.setTokenEscrow, 'TICK', 20);
        sinon.assert.calledWithExactly(db.getSwapInfo, null, 20);
        assert.deepStrictEqual(actions.processAction.getCalls().map(call =>
            [call.args[0], call.args[2].ACTION_INDEX]),
            [['DISPENSER_EXPIRE', 10], ['COINPAY_EXPIRE', 300], ['ORDER_EXPIRE', 30]]);
    });

    it('leaves rollback re-derive with the same forward holder', async function () {
        let offers = [offer('order', 10), offer('swap', 20)];
        let db = activationDb(offers, [commitment(20, 200)]);
        let actions = activationActions();
        sinon.stub(gate, 'isActivationBlock').returns(true);
        actions.processAction.callsFake(async (name, params, data) => {
            offers = offers.filter(row => row.action_index !== data.ACTION_INDEX);
        });
        await activation.reconcileOwnershipEscrowAtActivation(
            actions, db, { NETWORK: 'mainnet', COIN: 'BTC' }, 100, 1000);

        let updateArgs;
        db.doQuery = async (sql, args) => {
            if(/SELECT DISTINCT tk.tick/.test(sql)) return [{ tick: 'TICK' }];
            if(/SELECT o.action_index FROM orders/.test(sql))
                return offers.map(row => ({ action_index: row.action_index }));
            if(/UPDATE tokens SET escrow_action_index/.test(sql)) updateArgs = args;
            return [];
        };
        await rederive.rederiveTokenEscrow(db);
        assert.deepStrictEqual(updateArgs, [20, 'TICK']);
    });
});
