/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC, https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available; contact
 * legal@dankest.llc.
 *
 **********************************************************************
 *
 * Both sides of the ownership escrow holder gate for each release and refusal
 * path it touches: order cancel, order expiry, swap cancel, swap expiry and the
 * COINPAY holder refusal. The registry row is read through a read overlay that
 * arms regtest at ARM_HEIGHT, so the gate module itself is never stubbed and a
 * height one below the arm must keep the legacy one-argument release and the
 * legacy delivery.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createMockIndexer, createBaseData } = require('../../../fixtures/mocks');
const gateRegistry = require('../../../../src/consensus/gate_registry.js');
const ownershipEscrow = require('../../../../src/consensus/ownership_escrow_gate.js');
const Order_Expire = require('../../../../src/actions/order_expire/index.js');
const Swap = require('../../../../src/actions/swap/index.js');
const Swap_Expire = require('../../../../src/actions/swap_expire/index.js');
const { OWNER_ADDR, BLOCK_TIME, makeParams, makeOrderContext } =
    require('../../actions/market/order.test/helpers/order_context.js');
const { PAYEE, SELLER, makeOrderInfo: makeCoinpaySeller, makeCoinOrderInfo, createCoinpayHarness } =
    require('../../actions/market/coinpay.test/helpers/coinpay_harness.js');

const ARM_HEIGHT = 1000;
const BELOW = ARM_HEIGHT - 1;
const SWAP_SOURCE = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH';

const HOLDER_GATE = 'ownership_escrow_holder_activation.OWNERSHIP_ESCROW_HOLDER_ACTIVATION';
let restoreOverlay = null;

// Arms the holder gate at ARM_HEIGHT on regtest, over whatever overlay is installed.
function armHolderGateAt(height) {
    const registry = gateRegistry.registry;
    const base = registry.getReadOverlay();
    registry.setReadOverlay((key, value) => {
        const read = base ? base(key, value) : value;
        return key === HOLDER_GATE ? Object.assign({}, read, { regtest: height }) : read;
    });
    return () => registry.setReadOverlay(base);
}

function handlerCtx(indexer) {
    return {
        config: indexer.config, util: indexer.util, mapper: indexer.mapper,
        decoderDb: indexer.decoderDb, indexerDb: indexer.indexerDb,
        protocolChanges: { isDefined: sinon.stub().returns(true), isEnabled: sinon.stub().resolves(true) },
        processAction: sinon.stub().resolves(),
    };
}

// Runs one ownership-order cancel at `height`; returns the clearTokenEscrow stub.
async function cancelOwnershipOrder(height) {
    const { indexer, order } = makeOrderContext();
    indexer.indexerDb.getOrderInfo.resolves({ ACTION_INDEX: 42, SOURCE: OWNER_ADDR, GIVE_TICK: 'RAREPEPE',
        GIVE_REMAINING: '1', GET_TICK: 'PEPECASH', ORDER_STATUS: 'open', GIVE_OWNERSHIP: 1 });
    indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);
    indexer.indexerDb.clearTokenEscrow = sinon.stub().resolves();
    const data = createBaseData({ ACTION: 'ORDER', FORMAT: 1, SOURCE: OWNER_ADDR, BLOCK_TIME,
        COIN: 'BTC', BLOCK_INDEX: height });
    await order.parse(makeParams('1|42|'), data, false);
    assert.strictEqual(data['STATUS'], 'valid');
    return indexer.indexerDb.clearTokenEscrow;
}

async function expireOwnershipOrder(height) {
    const indexer = createMockIndexer();
    const handler = new Order_Expire(handlerCtx(indexer));
    indexer.util.resetLists();
    indexer.indexerDb.clearTokenEscrow = sinon.stub().resolves();
    indexer.indexerDb.getOrderInfo.resolves({ ACTION_INDEX: 50, SOURCE: SWAP_SOURCE, GIVE_TICK: 'TEST',
        GIVE_REMAINING: '100', GET_TICK: 'OTHER', GIVE_OWNERSHIP: 1 });
    indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);
    const data = createBaseData({ ACTION: 'ORDER_EXPIRE', ACTION_INDEX: 50, BLOCK_INDEX: height });
    await handler.parse(null, data, null);
    return indexer.indexerDb.clearTokenEscrow;
}

function ownershipSwapInfo() {
    return { ACTION_INDEX: 10, SOURCE: SWAP_SOURCE, SWAP_STATUS: 'open', GIVE_TICK: 'GIVE',
        GIVE_AMOUNT: '10', GIVE_REMAINING: '10', GIVE_OWNERSHIP: 1, GET_TICK: 'GET', GET_AMOUNT: '5',
        GET_COIN: 'BTC', GIVE_COIN: 'BTC', GET_ADDRESS: SWAP_SOURCE, ALLOW_LIST: null, BLOCK_LIST: null };
}

async function cancelOwnershipSwap(height) {
    const indexer = createMockIndexer();
    const handler = new Swap(handlerCtx(indexer));
    indexer.util.resetLists();
    indexer.indexerDb.clearTokenEscrow = sinon.stub().resolves();
    indexer.indexerDb.getSwapInfo.resolves(ownershipSwapInfo());
    const data = createBaseData({ ACTION: 'SWAP', FORMAT: 1, BLOCK_INDEX: height });
    await handler.parse(['1', '10', ''], data, null);
    assert.strictEqual(data['STATUS'], 'valid');
    return indexer.indexerDb.clearTokenEscrow;
}

async function expireOwnershipSwap(height) {
    const indexer = createMockIndexer();
    const handler = new Swap_Expire(handlerCtx(indexer));
    indexer.util.resetLists();
    indexer.indexerDb.clearTokenEscrow = sinon.stub().resolves();
    indexer.indexerDb.getSwapInfo.resolves(ownershipSwapInfo());
    const data = createBaseData({ ACTION: 'SWAP_EXPIRE', ACTION_INDEX: 10, BLOCK_INDEX: height });
    await handler.parse(null, data, null);
    return indexer.indexerDb.clearTokenEscrow;
}

// A COINPAY for ownership order 10 while another offer (20) holds the tick's gate.
async function payOwnershipOrderHeldElsewhere(height) {
    const { indexer, handler } = createCoinpayHarness();
    const transfer = sinon.stub(indexer.util, 'transferTokenOwnership').resolves();
    indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 11).resolves(makeCoinOrderInfo());
    indexer.indexerDb.getOrderInfo.withArgs(sinon.match.any, 10).resolves(
        makeCoinpaySeller({ ACTION_INDEX: 10, GIVE_TICK: 'TEST', GIVE_OWNERSHIP: 1 }));
    indexer.indexerDb.getTokenEscrow.resolves(20);
    indexer.indexerDb.getTokenInfo.resolves({ TICK: 'TEST', OWNER: SELLER });
    const data = createBaseData({ ACTION: 'COINPAY', FORMAT: 0, COIN_DESTINATION: PAYEE,
        COIN_AMOUNT: '0.001', BLOCK_TIME: 1000, BLOCK_INDEX: height });
    await handler.parse(['0', '42'], data, null);
    return { status: data['STATUS'], transfer };
}

describe('ownership escrow holder gate: both sides of the activation height @regression @tier2', function () {
    beforeEach(function () { restoreOverlay = armHolderGateAt(ARM_HEIGHT); });
    afterEach(function () {
        if (restoreOverlay) restoreOverlay();
        restoreOverlay = null;
        sinon.restore();
    });

    it('reads the gate dark one block below the arm and live at the arm', function () {
        assert.strictEqual(ownershipEscrow.isOwnershipEscrowHolderActive(BELOW, 'regtest', 'BTC'), false);
        assert.strictEqual(ownershipEscrow.isOwnershipEscrowHolderActive(ARM_HEIGHT, 'regtest', 'BTC'), true);
        assert.strictEqual(ownershipEscrow.isActivationBlock(ARM_HEIGHT, 'regtest', 'BTC'), true);
    });

    it('order cancel below the gate keeps the legacy one-argument release', async function () {
        sinon.assert.calledOnceWithExactly(await cancelOwnershipOrder(BELOW), 'RAREPEPE');
    });

    it('order cancel at the gate releases only for the cancelling order', async function () {
        sinon.assert.calledOnceWithExactly(await cancelOwnershipOrder(ARM_HEIGHT), 'RAREPEPE', 42);
    });

    it('order expiry below the gate keeps the legacy one-argument release', async function () {
        sinon.assert.calledOnceWithExactly(await expireOwnershipOrder(BELOW), 'TEST');
    });

    it('order expiry at the gate releases only for the expiring order', async function () {
        sinon.assert.calledOnceWithExactly(await expireOwnershipOrder(ARM_HEIGHT), 'TEST', 50);
    });

    it('swap cancel below the gate keeps the legacy one-argument release', async function () {
        sinon.assert.calledOnceWithExactly(await cancelOwnershipSwap(BELOW), 'GIVE');
    });

    it('swap cancel at the gate releases only for the cancelling swap', async function () {
        sinon.assert.calledOnceWithExactly(await cancelOwnershipSwap(ARM_HEIGHT), 'GIVE', 10);
    });

    it('swap expiry below the gate keeps the legacy one-argument release', async function () {
        sinon.assert.calledOnceWithExactly(await expireOwnershipSwap(BELOW), 'GIVE');
    });

    it('swap expiry at the gate releases only for the expiring swap', async function () {
        sinon.assert.calledOnceWithExactly(await expireOwnershipSwap(ARM_HEIGHT), 'GIVE', 10);
    });

    it('COINPAY below the gate delivers ownership even when another offer holds the gate', async function () {
        const { status, transfer } = await payOwnershipOrderHeldElsewhere(BELOW);
        assert.strictEqual(status, 'valid');
        sinon.assert.calledOnce(transfer);
    });

    it('COINPAY at the gate refuses a seller that does not hold the gate', async function () {
        const { status, transfer } = await payOwnershipOrderHeldElsewhere(ARM_HEIGHT);
        assert.strictEqual(status, 'invalid: ownership escrow holder');
        sinon.assert.notCalled(transfer);
    });
});
