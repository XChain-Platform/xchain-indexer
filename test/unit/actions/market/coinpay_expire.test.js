// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon  = require('sinon');
const { createMockIndexer, createBaseData } = require('../../../fixtures/mocks');
const { stubGate } = require('../../../helpers/gate_modules.js');

const Coinpay_Expire = require('../../../../src/actions/coinpay_expire.js');

const SELLER = '1SellerAddressXXXXXXXXXXXXXXXbR3kNE';
const BUYER  = '1BuyerAddressXXXXXXXXXXXXXXXXfUzXFr';
const SWEEP  = '1SweepDestinationXXXXXXXXXXXXXXXXXWA';
let indexer, actionsCtx, handler;
const OWNERSHIP_GATE = 'ownership_escrow_holder_activation.OWNERSHIP_ESCROW_HOLDER_ACTIVATION';
const RESIDUAL_GATE = 'order_complete_residual_refund_activation.ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION';

function makeObligation(overrides = {}) {
    return { ACTION_INDEX: 42, COIN_AMOUNT: '0.001', ...overrides };
}

function makeSellerOrder(overrides = {}) {
    return {
        ACTION_INDEX: 10, SOURCE: SELLER, GIVE_TICK: 'TEST', GIVE_REMAINING: '50',
        ORDER_STATUS: 'open', GIVE_OWNERSHIP: null, ...overrides,
    };
}

function makeCoinOrder(overrides = {}) {
    return {
        ACTION_INDEX: 11, SOURCE: BUYER, GIVE_TICK: null,   // coin side
        GIVE_REMAINING: '0.001', ORDER_STATUS: 'open', GIVE_OWNERSHIP: null,
        ...overrides,
    };
}

// The native match escrows the SELLER's token leg. Seller is the original (get) order
// (get_action_index=10), so its token side is give_amount ('50' TEST); the coin leg
// (get_amount, '0.001') equals the obligation's COIN_AMOUNT and must NOT be released.
function makeMatchAmounts(overrides = {}) {
    return {
        give_action_index: 11, get_action_index: 10,
        give_amount: '50',      // token leg (what the seller escrowed)
        get_amount: '0.001',   // native-coin leg (== obligation COIN_AMOUNT)
        ...overrides,
    };
}

function addExpireStubs(db) {
    db.getCoinpayObligationInfo = sinon.stub().resolves(makeObligation());
    db.getOrderMatchOrders      = sinon.stub().resolves({ give_action_index: 11, get_action_index: 10 });
    db.getOrderMatchAmounts     = sinon.stub().resolves(makeMatchAmounts());
    db.getOrderInfo             = sinon.stub();
    db.getOrderInfo.withArgs(sinon.match.any, 11).resolves(makeCoinOrder());
    db.getOrderInfo.withArgs(sinon.match.any, 10).resolves(makeSellerOrder());
    db.createActionIndex        = sinon.stub().resolves(99);
    db.createCoinpayExpire      = sinon.stub().resolves();
    db.createCoinpayStatus      = sinon.stub().resolves();
    db.createOrderStatus        = sinon.stub().resolves();
    db.getPendingCoinpayObligationsByOrder = sinon.stub().resolves([]);
    db.getOrderSweepDestination = sinon.stub().resolves(null);
    db.clearTokenEscrow         = sinon.stub().resolves();
}

function setupExpireFixture() {
    indexer = createMockIndexer();
    addExpireStubs(indexer.indexerDb);
    actionsCtx = {
        config: indexer.config, util: indexer.util, mapper: indexer.mapper,
        decoderDb: indexer.decoderDb, indexerDb: indexer.indexerDb,
        protocolChanges: indexer.protocolChanges,   // isEnabled -> true (regtest genesis) by default
    };
    handler = new Coinpay_Expire(actionsCtx);
    indexer.util.resetLists();
}

describe('Coinpay_Expire (COINPAY_EXPIRE) @regression @tier2', function () {
    beforeEach(setupExpireFixture);
    afterEach(function () { sinon.restore(); });

    // ─── Early-exit guards ────────────────────────────────────────────────

    describe('early-exit guards', function () {

        it('returns without writing when obligation does not exist', async function () {
            indexer.indexerDb.getCoinpayObligationInfo.resolves(null);
            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);
            assert.ok(indexer.indexerDb.createCoinpayExpire.notCalled);
        });

        it('returns without writing when getOrderMatchOrders returns null', async function () {
            indexer.indexerDb.getOrderMatchOrders.resolves(null);
            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);
            assert.ok(indexer.indexerDb.createCoinpayExpire.notCalled);
        });

        it('returns when one order is missing', async function () {
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(null);
            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);
            assert.ok(indexer.indexerDb.createCoinpayExpire.notCalled);
        });

    });

});

describe('Coinpay_Expire coin-side transitions @regression @tier1', function () {
    beforeEach(setupExpireFixture);
    afterEach(function () { sinon.restore(); });

    it('finalises a cancelling coin-side order after its last missed payment', async function () {
        indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 11)
            .resolves(makeCoinOrder({ ORDER_STATUS: 'cancelling' }));
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.withArgs(11).resolves([]);

        await handler.parse(null, createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 }), null);

        sinon.assert.calledWith(indexer.indexerDb.createOrderStatus, 99, 11, 'cancelled');
    });

    it('finalises an expiring coin-side order after its last missed payment', async function () {
        indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 11)
            .resolves(makeCoinOrder({ ORDER_STATUS: 'expiring' }));
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.withArgs(11).resolves([]);

        await handler.parse(null, createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 }), null);

        sinon.assert.calledWith(indexer.indexerDb.createOrderStatus, 99, 11, 'expired');
    });

    it('keeps a coin-side order transitional while another payment remains', async function () {
        indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 11)
            .resolves(makeCoinOrder({ ORDER_STATUS: 'expiring' }));
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.withArgs(11).resolves([43]);

        await handler.parse(null, createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 }), null);

        assert.ok(!indexer.indexerDb.createOrderStatus.calledWith(99, 11, 'expired'));
    });

    it('does not add coin-side finalisation below activation', async function () {
        indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 11)
            .resolves(makeCoinOrder({ ORDER_STATUS: 'cancelling' }));
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.withArgs(11).resolves([]);
        stubGate(sinon, RESIDUAL_GATE, false);

        await handler.parse(null, createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 }), null);

        assert.ok(!indexer.indexerDb.createOrderStatus.calledWith(99, 11, 'cancelled'));
    });
});

describe('Coinpay_Expire (COINPAY_EXPIRE) @regression @tier2', function () {
    beforeEach(setupExpireFixture);
    afterEach(function () { sinon.restore(); });

    function useOwnershipSeller(status){
        const seller = makeSellerOrder({ ORDER_STATUS: status, GIVE_OWNERSHIP: 1 });
        indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(seller);
        return seller;
    }

    it('keeps an open ownership order gate armed after an unpaid match expires', async function () {
        useOwnershipSeller('open');
        const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
        await handler.parse(null, data, null);
        sinon.assert.notCalled(indexer.indexerDb.clearTokenEscrow);
    });

    it('holder-checks the ownership gate when the last cancelling obligation expires', async function () {
        useOwnershipSeller('cancelling');
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);
        indexer.indexerDb.getTokenEscrow = sinon.stub().resolves(10);
        const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
        await handler.parse(null, data, null);
        sinon.assert.calledWith(indexer.indexerDb.clearTokenEscrow, 'TEST', 10);
    });

    it('leaves the gate and ownership alone when a finalizing ownership order does not hold the gate', async function () {
        useOwnershipSeller('cancelling');
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);
        indexer.indexerDb.getOrderSweepDestination = sinon.stub().resolves('n4VQ5YdHf7hLQ2gWQYYrcxoE5B7nWuDFNF');
        indexer.indexerDb.getTokenEscrow = sinon.stub().resolves(77);
        const transfer = sinon.stub(handler.util, 'transferTokenOwnership').resolves();
        const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
        await handler.parse(null, data, null);
        sinon.assert.notCalled(transfer);
        sinon.assert.notCalled(indexer.indexerDb.clearTokenEscrow);
        sinon.assert.calledWith(indexer.indexerDb.createOrderStatus, sinon.match.any, 10, 'cancelled');
    });

    it('preserves the open-order gate release below the holder-check activation', async function () {
        useOwnershipSeller('open');
        stubGate(sinon, OWNERSHIP_GATE, false);
        const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
        await handler.parse(null, data, null);
        sinon.assert.calledWith(indexer.indexerDb.clearTokenEscrow, 'TEST');
        assert.strictEqual(indexer.indexerDb.clearTokenEscrow.firstCall.args.length, 1);
    });
});

describe('Coinpay_Expire (COINPAY_EXPIRE) @regression @tier2', function () {
    beforeEach(setupExpireFixture);
    afterEach(function () { sinon.restore(); });

    // ─── Normal expiry ────────────────────────────────────────────────────

    describe('normal expiry', function () {

        it('creates coinpay_expire record', async function () {
            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);
            assert.ok(indexer.indexerDb.createCoinpayExpire.calledOnce);
        });

        it('sets coinpay obligation status to expired', async function () {
            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);
            const expiredCall = indexer.indexerDb.createCoinpayStatus.getCalls()
                .find(c => c.args[2] === 'expired');
            assert.ok(expiredCall, 'obligation should be marked expired');
        });

        it('sets ORDER_MATCH status to expired', async function () {
            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);
            const expiredCall = indexer.indexerDb.createOrderStatus.getCalls()
                .find(c => c.args[2] === 'expired');
            assert.ok(expiredCall, 'ORDER_MATCH should be marked expired');
        });

        it('calls updateBalances after processing', async function () {
            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);
            assert.ok(indexer.indexerDb.updateBalances.calledOnce);
        });

        it('calls updateTokens after processing', async function () {
            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);
            assert.ok(indexer.indexerDb.updateTokens.calledOnce);
        });

        it('calls mapper.createMappings after processing', async function () {
            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);
            assert.ok(indexer.mapper.createMappings.calledOnce);
        });

        it('tracks seller address for balance update', async function () {
            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);
            const addresses = indexer.util.getAddressesList();
            assert.ok(Object.keys(addresses).includes(SELLER), 'seller should be tracked for balance update');
        });

    });

});

describe('Coinpay_Expire (COINPAY_EXPIRE) @regression @tier2', function () {
    beforeEach(setupExpireFixture);
    afterEach(function () { sinon.restore(); });

    describe('escrow-release amount (CP-EXPIRE-1)', function () {

        it('releases the SELLER token leg (give/get amount), NOT the obligation COIN_AMOUNT', async function () {
            // Seller escrowed 50 TEST; obligation COIN_AMOUNT is 0.001 (the buyer coin leg).
            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);

            const escrowCall = indexer.indexerDb.createEscrow.getCalls().find(c => c.args[1] === 'TEST');
            const creditCall = indexer.indexerDb.createCredit.getCalls().find(c => c.args[1] === 'TEST');
            assert.ok(escrowCall, 'an escrow adjustment for the seller token must be written');
            assert.ok(creditCall, 'a credit for the seller token must be written');
            // createEscrow(action_index, tick, amount, address); credit mirrors it positive.
            assert.strictEqual(Number(creditCall.args[2]), 50, 'credit must equal the escrowed token leg, not COIN_AMOUNT');
            assert.strictEqual(Number(escrowCall.args[2]), -50, 'escrow debit must mirror the token leg');
            // Guard against the original bug: never release the native-coin amount as a token.
            assert.notStrictEqual(Number(creditCall.args[2]), 0.001, 'must not release COIN_AMOUNT as a token quantity');
        });

        it('routes the token leg (not COIN_AMOUNT) to the sweep destination in cancelling state', async function () {
            const cancellingOrder = makeSellerOrder({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '0' });
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(cancellingOrder);
            indexer.indexerDb.getOrderSweepDestination.resolves(SWEEP);

            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);

            const creditCall = indexer.indexerDb.createCredit.getCalls().find(c => c.args[1] === 'TEST' && c.args[3] === SWEEP);
            assert.ok(creditCall, 'token leg must be credited to the sweep destination');
            assert.strictEqual(Number(creditCall.args[2]), 50, 'sweep credit must be the token leg, not COIN_AMOUNT');
        });

        it('LEGACY (flag OFF): preserves the pre-flag-day COIN_AMOUNT release for replay parity', async function () {
            actionsCtx.protocolChanges.isEnabled = sinon.stub().resolves(false);

            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);

            const creditCall = indexer.indexerDb.createCredit.getCalls().find(c => c.args[1] === 'TEST');
            assert.ok(creditCall, 'legacy path still writes a credit');
            assert.strictEqual(Number(creditCall.args[2]), 0.001, 'below the flag-day the legacy COIN_AMOUNT release is preserved');
        });

    });

});

describe('Coinpay_Expire (COINPAY_EXPIRE) @regression @tier2', function () {
    beforeEach(setupExpireFixture);
    afterEach(function () { sinon.restore(); });

    // ─── Seller order state transitions ─────────────────────────────────

    describe('seller order state transitions', function () {

        it('finalises a cancelling seller order with no remaining obligations', async function () {
            const cancellingOrder = makeSellerOrder({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '20' });
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(cancellingOrder);
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);

            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);

            const cancelledCall = indexer.indexerDb.createOrderStatus.getCalls()
                .find(c => c.args[2] === 'cancelled');
            assert.ok(cancelledCall, 'seller order should be finalised to cancelled');
        });

        it('finalises an expiring seller order with no remaining obligations', async function () {
            const expiringOrder = makeSellerOrder({ ORDER_STATUS: 'expiring', GIVE_REMAINING: '20' });
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(expiringOrder);
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);

            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);

            const expiredCall = indexer.indexerDb.createOrderStatus.getCalls()
                .find(c => c.args[2] === 'expired');
            assert.ok(expiredCall, 'seller order should be finalised to expired');
        });

    });
});

describe('Coinpay_Expire (COINPAY_EXPIRE) @regression @tier2', function () {
    beforeEach(setupExpireFixture);
    afterEach(function () { sinon.restore(); });

    describe('seller order state transitions', function () {

        it('does NOT finalise seller when obligations still remain', async function () {
            const cancellingOrder = makeSellerOrder({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '20' });
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(cancellingOrder);
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([{ id: 77 }]);

            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);

            const cancelledCall = indexer.indexerDb.createOrderStatus.getCalls()
                .find(c => c.args[2] === 'cancelled');
            assert.ok(!cancelledCall, 'must not finalise while obligations remain');
        });

        it('open seller order is not finalised (no cancelling/expiring state)', async function () {
            // Default seller is in 'open' status (no finalisation needed)
            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);
            // createOrderStatus is called for the ORDER_MATCH (expired), but not for the seller itself
            const sellerFinalised = indexer.indexerDb.createOrderStatus.getCalls()
                .filter(c => c.args[2] === 'cancelled' || c.args[2] === 'expired')
                .some(c => c.args[1] === 10);
            assert.ok(!sellerFinalised, 'open seller order should not be touched by finalisation');
        });

    });

});

describe('Coinpay_Expire (COINPAY_EXPIRE) @regression @tier2', function () {
    beforeEach(setupExpireFixture);
    afterEach(function () { sinon.restore(); });

    // ─── Sweep-destination routing ────────────────────────────────────────

    describe('sweep-destination routing', function () {

        it('routes released tokens to sweep destination when seller is in cancelling', async function () {
            const cancellingOrder = makeSellerOrder({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '20' });
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(cancellingOrder);
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);
            indexer.indexerDb.getOrderSweepDestination.resolves(SWEEP);

            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42 });
            await handler.parse(null, data, null);

            const addresses = indexer.util.getAddressesList();
            assert.ok(Object.keys(addresses).includes(SWEEP), 'sweep destination should be tracked');
        });

        it('refunds a list-blocked sweep release to the seller SOURCE', async function () {
            const cancellingOrder = makeSellerOrder({ ORDER_STATUS: 'cancelling', GIVE_REMAINING: '20' });
            indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(cancellingOrder);
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);
            indexer.indexerDb.getOrderSweepDestination.resolves(SWEEP);
            indexer.indexerDb.isActionAllowed.callsFake(async (address, tick) =>
                !(address === SWEEP && tick === 'TEST'));
            const capture = sinon.stub(indexer.util, 'processTransactionLedgerChanges').resolves();
            const data = createBaseData({ ACTION: 'COINPAY_EXPIRE', ACTION_INDEX: 42, BLOCK_INDEX: 100 });
            await handler.parse(null, data, null);
            const credits = capture.getCall(0).args[2];
            assert.ok(credits.some(row => row[0] === 'TEST' && row[2] === cancellingOrder['SOURCE']));
            assert.ok(!credits.some(row => row[0] === 'TEST' && row[2] === SWEEP));
        });

    });
});
