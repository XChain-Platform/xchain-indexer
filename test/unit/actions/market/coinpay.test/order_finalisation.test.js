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
// COINPAY seller-order finalisation: a cancelling or expiring seller order is
// closed once no obligation remains (with its sweep destination as the refund
// target), and settlement stops early when the match or an order is missing.
// Part of the Coinpay suite; see ../coinpay.test.js.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData } = require('../../../../fixtures/mocks');
const { stubGate } = require('../../../../helpers/gate_modules.js');
const { PAYEE, makeOrderInfo, makeCoinOrderInfo, useCoinpayHarness } = require('./helpers/coinpay_harness.js');

// The harness under test. useCoinpayHarness rebuilds it before every test and
// restores sinon after it; bind copies it into the names the tests read.
let indexer, handler;
const bind = (h) => { ({ indexer, handler } = h); };
const RESIDUAL_GATE = 'order_complete_residual_refund_activation.ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION';

describe('Coinpay (COINPAY) @regression @tier2', function () {
    useCoinpayHarness(bind);

    // ─── Seller order finalisation ────────────────────────────────────────

    describe('seller order transition states', function () {
        it('finalises a cancelling seller order when no more obligations remain', async function () {
            // Seller order in 'cancelling' state with remaining balance
            const cancellingOrder = makeOrderInfo({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '10' });
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(cancellingOrder);
            // Re-fetch (updated) returns same object (same remaining)
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(cancellingOrder);
            // No pending obligations remain
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);

            const data = createBaseData({
                ACTION: 'COINPAY', FORMAT: 0,
                COIN_DESTINATION: PAYEE, COIN_AMOUNT: '0.001', BLOCK_TIME: 1000,
            });
            await handler.parse(['0', '42'], data, null);

            // Should have called createOrderStatus with 'cancelled'
            const cancelledCall = indexer.indexerDb.createOrderStatus.getCalls()
                .find(c => c.args[2] === 'cancelled');
            assert.ok(cancelledCall, 'seller order should be marked cancelled');
        });

        it('does NOT finalise a cancelling seller order when obligations remain', async function () {
            const cancellingOrder = makeOrderInfo({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '10' });
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(cancellingOrder);
            // One pending obligation still exists
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([{ id: 99 }]);

            const data = createBaseData({
                ACTION: 'COINPAY', FORMAT: 0,
                COIN_DESTINATION: PAYEE, COIN_AMOUNT: '0.001', BLOCK_TIME: 1000,
            });
            await handler.parse(['0', '42'], data, null);

            const cancelledCall = indexer.indexerDb.createOrderStatus.getCalls()
                .find(c => c.args[2] === 'cancelled');
            assert.ok(!cancelledCall, 'seller order must NOT be cancelled while obligations remain');
        });
    });
});

describe('Coinpay transitional order finalisation @regression @tier1', function () {
    useCoinpayHarness(bind);

    function updated(seller, coin = makeCoinOrderInfo()){
        indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(seller);
        indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 11).resolves(coin);
    }

    it('keeps a cancelling seller transitional while another payment remains', async function () {
        const seller = makeOrderInfo({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '7', GET_REMAINING: '0' });
        updated(seller);
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.withArgs(10).resolves([43]);

        await handler.finalizeOrders(createBaseData({ BLOCK_INDEX: 200, ACTION_INDEX: 300 }),
            seller, makeCoinOrderInfo(), [], []);

        assert.ok(!indexer.indexerDb.createOrderStatus.calledWith(300, 10, 'complete'));
        assert.ok(!indexer.indexerDb.createOrderStatus.calledWith(300, 10, 'cancelled'));
    });

    for(const [transition, terminal] of [['cancelling', 'cancelled'], ['expiring', 'expired']]){
        it(`finalises the ${transition} seller after its last payment`, async function () {
            const seller = makeOrderInfo({ ORDER_STATUS: transition, GIVE_REMAINING: '7', GET_REMAINING: '0' });
            updated(seller);
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.withArgs(10).resolves([]);
            const credits = [], escrows = [];

            await handler.finalizeOrders(createBaseData({ BLOCK_INDEX: 200, ACTION_INDEX: 300 }),
                seller, makeCoinOrderInfo(), credits, escrows);

            assert.ok(!indexer.indexerDb.createOrderStatus.calledWith(300, 10, 'complete'));
            sinon.assert.calledWith(indexer.indexerDb.createOrderStatus, 300, 10, terminal);
            assert.deepStrictEqual(credits, [['TEST', '7', seller.SOURCE]]);
            assert.strictEqual(String(escrows[0][1]), '-7');
        });
    }

    it('routes the final cancelling residual to its sweep destination', async function () {
        const sweep = '1SweepDestXXXXXXXXXXXXXXXXXXXXabc123';
        const seller = makeOrderInfo({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '7', GET_REMAINING: '0' });
        updated(seller);
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.withArgs(10).resolves([]);
        indexer.indexerDb.getOrderSweepDestination.resolves(sweep);
        const credits = [], escrows = [];

        await handler.finalizeOrders(createBaseData({ BLOCK_INDEX: 200, ACTION_INDEX: 300 }),
            seller, makeCoinOrderInfo(), credits, escrows);

        assert.deepStrictEqual(credits, [['TEST', '7', sweep]]);
        assert.strictEqual(String(escrows[0][1]), '-7');
    });

    it('preserves a cancelling coin-side order until its last payment', async function () {
        const seller = makeOrderInfo();
        const coin = makeCoinOrderInfo({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '0', GET_REMAINING: '0' });
        updated(seller, coin);
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.withArgs(11).resolves([43]);

        await handler.finalizeOrders(createBaseData({ BLOCK_INDEX: 200, ACTION_INDEX: 300 }),
            seller, coin, [], []);

        assert.ok(!indexer.indexerDb.createOrderStatus.calledWith(300, 11, 'complete'));
        assert.ok(!indexer.indexerDb.createOrderStatus.calledWith(300, 11, 'cancelled'));
    });

    it('finalises a cancelling coin-side order after its last payment', async function () {
        const seller = makeOrderInfo();
        const coin = makeCoinOrderInfo({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '0', GET_REMAINING: '0' });
        updated(seller, coin);
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.withArgs(11).resolves([]);

        await handler.finalizeOrders(createBaseData({ BLOCK_INDEX: 200, ACTION_INDEX: 300 }),
            seller, coin, [], []);

        assert.ok(!indexer.indexerDb.createOrderStatus.calledWith(300, 11, 'complete'));
        sinon.assert.calledWith(indexer.indexerDb.createOrderStatus, 300, 11, 'cancelled');
    });

    it('finalises an expiring coin-side order after its last payment', async function () {
        const seller = makeOrderInfo();
        const coin = makeCoinOrderInfo({ ORDER_STATUS: 'expiring', GIVE_REMAINING: '0', GET_REMAINING: '0' });
        updated(seller, coin);
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.withArgs(11).resolves([]);

        await handler.finalizeOrders(createBaseData({ BLOCK_INDEX: 200, ACTION_INDEX: 300 }),
            seller, coin, [], []);

        assert.ok(!indexer.indexerDb.createOrderStatus.calledWith(300, 11, 'complete'));
        sinon.assert.calledWith(indexer.indexerDb.createOrderStatus, 300, 11, 'expired');
    });

    it('keeps the legacy complete write below activation', async function () {
        const seller = makeOrderInfo({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '7', GET_REMAINING: '0' });
        updated(seller);
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.withArgs(10).resolves([43]);
        stubGate(sinon, RESIDUAL_GATE, false);

        await handler.finalizeOrders(createBaseData({ BLOCK_INDEX: 1, ACTION_INDEX: 300 }),
            seller, makeCoinOrderInfo(), [], []);

        sinon.assert.calledWith(indexer.indexerDb.createOrderStatus, 300, 10, 'complete');
    });

    it('uses the payment block when cancellation began before activation', async function () {
        const seller = makeOrderInfo({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '7', GET_REMAINING: '0' });
        updated(seller);
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.withArgs(10).resolves([43]);
        handler.config.NETWORK = 'mainnet';
        handler.config.COIN = 'BTC';

        await handler.finalizeOrders(createBaseData({ BLOCK_INDEX: 982271, ACTION_INDEX: 299 }),
            seller, makeCoinOrderInfo(), [], []);
        sinon.assert.calledWith(indexer.indexerDb.createOrderStatus, 299, 10, 'complete');

        indexer.indexerDb.createOrderStatus.resetHistory();
        await handler.finalizeOrders(createBaseData({ BLOCK_INDEX: 982272, ACTION_INDEX: 300 }),
            seller, makeCoinOrderInfo(), [], []);
        assert.ok(!indexer.indexerDb.createOrderStatus.calledWith(300, 10, 'complete'));
        assert.ok(!indexer.indexerDb.createOrderStatus.calledWith(300, 10, 'cancelled'));
    });
});

describe('Coinpay (COINPAY) @regression @tier2', function () {
    useCoinpayHarness(bind);

    function setUpdatedOrders(seller){
        indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(seller);
        indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 11).resolves(makeCoinOrderInfo());
    }

    it('refunds a completing seller residual exactly once', async function () {
        const before = makeOrderInfo({ ORDER_STATUS: 'open' });
        setUpdatedOrders(makeOrderInfo({ GIVE_REMAINING: '50', GET_REMAINING: '0' }));
        const credits = [], escrows = [];
        const data = createBaseData({ BLOCK_INDEX: 200, ACTION_INDEX: 300 });

        await handler.finalizeOrders(data, before, makeCoinOrderInfo(), credits, escrows);

        assert.deepStrictEqual(credits, [[before['GIVE_TICK'], '50', before['SOURCE']]]);
        assert.strictEqual(String(escrows[0][1]), '-50');

        const repeatedCredits = [], repeatedEscrows = [];
        await handler.finalizeOrders(data, makeOrderInfo({ ORDER_STATUS: 'complete' }),
            makeCoinOrderInfo(), repeatedCredits, repeatedEscrows);
        assert.deepStrictEqual(repeatedCredits, []);
        assert.deepStrictEqual(repeatedEscrows, []);
    });

    it('does not add a residual refund below the gate or during cancellation', async function () {
        setUpdatedOrders(makeOrderInfo({ GIVE_REMAINING: '50', GET_REMAINING: '0' }));
        const data = createBaseData({ BLOCK_INDEX: 200, ACTION_INDEX: 300 });
        const credits = [], escrows = [];
        const gate = stubGate(sinon, RESIDUAL_GATE, false);
        await handler.finalizeOrders(data, makeOrderInfo({ ORDER_STATUS: 'open' }),
            makeCoinOrderInfo(), credits, escrows);
        assert.deepStrictEqual(credits, []);
        assert.deepStrictEqual(escrows, []);

        gate.restore();
        const cancelCredits = [], cancelEscrows = [];
        const cancelling = makeOrderInfo({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '50', GET_REMAINING: '0' });
        setUpdatedOrders(cancelling);
        await handler.finalizeOrders(data, cancelling, makeCoinOrderInfo(), cancelCredits, cancelEscrows);
        assert.strictEqual(cancelCredits.length, 1, 'the existing cancellation branch refunds once');
        assert.strictEqual(cancelEscrows.length, 1, 'the residual branch must not duplicate cancellation');
    });
});

describe('Coinpay (COINPAY) @regression @tier2', function () {
    useCoinpayHarness(bind);

    describe('seller order transition states', function () {
        it('finalises an expiring seller order when no more obligations remain', async function () {
            const expiringOrder = makeOrderInfo({ ORDER_STATUS: 'expiring', GIVE_REMAINING: '10' });
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(expiringOrder);
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);

            const data = createBaseData({
                ACTION: 'COINPAY', FORMAT: 0,
                COIN_DESTINATION: PAYEE, COIN_AMOUNT: '0.001', BLOCK_TIME: 1000,
            });
            await handler.parse(['0', '42'], data, null);

            const expiredCall = indexer.indexerDb.createOrderStatus.getCalls()
                .find(c => c.args[2] === 'expired');
            assert.ok(expiredCall, 'expiring seller order should be marked expired when no obligations remain');
        });
    });

    describe('seller order transition states', function () {
        it('sweep destination used for refund when cancelling seller has one', async function () {
            const SWEEP_DEST = '1SweepDestXXXXXXXXXXXXXXXXXXXXabc123';
            const cancellingOrder = makeOrderInfo({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '20' });
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(cancellingOrder);
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);
            indexer.indexerDb.getOrderSweepDestination.resolves(SWEEP_DEST);

            const data = createBaseData({
                ACTION: 'COINPAY', FORMAT: 0,
                COIN_DESTINATION: PAYEE, COIN_AMOUNT: '0.001', BLOCK_TIME: 1000,
            });
            await handler.parse(['0', '42'], data, null);

            // getOrderSweepDestination must have been called
            assert.ok(indexer.indexerDb.getOrderSweepDestination.calledOnce,
                'getOrderSweepDestination should be called for a cancelling seller order');
        });

        it('refunds a list-blocked sweep residual to the seller SOURCE', async function () {
            const SWEEP_DEST = '1SweepDestXXXXXXXXXXXXXXXXXXXXabc123';
            const cancellingOrder = makeOrderInfo({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '20' });
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(cancellingOrder);
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);
            indexer.indexerDb.getOrderSweepDestination.resolves(SWEEP_DEST);
            indexer.indexerDb.isActionAllowed.callsFake(async (address, tick) =>
                !(address === SWEEP_DEST && tick === 'TEST'));
            const capture = sinon.stub(indexer.util, 'processTransactionLedgerChanges').resolves();
            const data = createBaseData({
                ACTION: 'COINPAY', FORMAT: 0, COIN_DESTINATION: PAYEE,
                COIN_AMOUNT: '0.001', BLOCK_TIME: 1000, BLOCK_INDEX: 100,
            });
            await handler.parse(['0', '42'], data, null);
            const credits = capture.getCall(0).args[2];
            assert.ok(credits.some(row => row[0] === 'TEST' && row[2] === cancellingOrder['SOURCE']));
            assert.ok(!credits.some(row => row[0] === 'TEST' && row[2] === SWEEP_DEST));
        });

    });
});

describe('Coinpay (COINPAY) @regression @tier2', function () {
    useCoinpayHarness(bind);

    // ─── Guard: matchOrders / orderInfo null ─────────────────────────────────

    describe('null matchOrders / orderInfo guard', function () {

        it('returns early when getOrderMatchOrders returns falsy', async function () {
            indexer.indexerDb.getOrderMatchOrders.resolves(null);

            const data = createBaseData({
                ACTION: 'COINPAY', FORMAT: 0,
                COIN_DESTINATION: PAYEE, COIN_AMOUNT: '0.001', BLOCK_TIME: 1000,
            });
            await handler.parse(['0', '42'], data, null);

            // updateBalances must not be called (early return before settlement)
            assert.ok(indexer.indexerDb.updateBalances.notCalled,
                'updateBalances should not be called when matchOrders is null');
        });

        it('returns early when giveOrderInfo is null', async function () {
            indexer.indexerDb.getOrderMatchOrders.resolves({ give_action_index: 11, get_action_index: 10 });
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 11).resolves(null);
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(makeCoinOrderInfo());

            const data = createBaseData({
                ACTION: 'COINPAY', FORMAT: 0,
                COIN_DESTINATION: PAYEE, COIN_AMOUNT: '0.001', BLOCK_TIME: 1000,
            });
            await handler.parse(['0', '42'], data, null);

            assert.ok(indexer.indexerDb.updateBalances.notCalled);
        });
    });
});

describe('Coinpay (COINPAY) @regression @tier2', function () {
    useCoinpayHarness(bind);

    describe('null matchOrders / orderInfo guard', function () {
        it('orders marked complete when GIVE_REMAINING <= 0 after settlement', async function () {
            // Override the re-fetched order info to show remaining = 0
            const doneOrder = makeOrderInfo({ GIVE_REMAINING: '0', GET_REMAINING: '0' });
            const doneCoin  = makeCoinOrderInfo({ GIVE_REMAINING: '0', GET_REMAINING: '0' });

            // Reads before createCoinpayStatus return normal orders; the re-fetch after
            // it returns exhausted ones.
            const settled = () => indexer.indexerDb.createCoinpayStatus.called;
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 11)
                .callsFake(async () => settled() ? doneCoin : makeCoinOrderInfo());
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10)
                .callsFake(async () => settled() ? doneOrder : makeOrderInfo());

            const data = createBaseData({
                ACTION: 'COINPAY', FORMAT: 0,
                COIN_DESTINATION: PAYEE, COIN_AMOUNT: '0.001', BLOCK_TIME: 1000,
            });
            await handler.parse(['0', '42'], data, null);

            // At least one 'complete' status must be recorded
            const completeCall = indexer.indexerDb.createOrderStatus.getCalls()
                .find(c => c.args[2] === 'complete');
            assert.ok(completeCall, 'at least one order should be marked complete when remaining=0');
        });

    });
});
