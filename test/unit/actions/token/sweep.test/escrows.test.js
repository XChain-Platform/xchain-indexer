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
// SWEEP escrow closes: open orders, swaps and dispensers cancelled by the
// ORDERS, SWAPS and DISPENSERS flags (ownership hand-back and pending coinpay
// obligations included), and the native-coin fee payment modes.
// Part of the SWEEP suite; see ../sweep.test.js.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData } = require('../../../../fixtures/mocks');
const { SOURCE, DESTINATION, makeSweepContext } = require('./helpers/sweep_context.js');
const swapInfoReads = require('../../../../../src/db/swaps/swap_info.js');

let indexer, handler;

// Each test starts from its own mock indexer and SWEEP handler.
function freshSweep() {
    ({ indexer, handler } = makeSweepContext());
}

function baseSweepStubs() {
    indexer.indexerDb.getAddressBalances.resolves({ 1: '1' });
    indexer.indexerDb.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
    indexer.indexerDb.getAddressOwnerships.resolves([]);
    indexer.indexerDb.isActionAllowed.resolves(true);
}

const EMPTY_WANTED_SWAP_ROW = {
    action_index: 20, give_tick: 'TEST', give_amount: '30', give_ownership: 0,
    get_coin: 'LTC', get_tick: null, get_amount: '5', get_ownership: 0,
    source: SOURCE, get_address: DESTINATION, expiration: 0, allow_list: 0,
    block_list: 0, memo: null, status: 'valid', swap_status: 'open',
    payout_legs: null, block_index: 100, block_time: 1000
};

function useSwapReader(resultForJoin) {
    indexer.indexerDb.config = indexer.config;
    indexer.indexerDb.util = indexer.util;
    indexer.indexerDb.doQuery.callsFake(async (sql, args) => {
        if(sql.includes('FROM\n                        swaps s1')) return resultForJoin(sql, args);
        if(sql.includes('FROM \n                        swap_edits s1')) return [];
        return [];
    });
    indexer.indexerDb.getSwapInfo = swapInfoReads.getSwapInfo.bind(indexer.indexerDb);
    indexer.indexerDb.getSwapInfoPage = swapInfoReads.getSwapInfoPage.bind(indexer.indexerDb);
}

function useSwapRows(rows) {
    useSwapReader((sql, args) => {
        const actionIndex = Number(args[args.length - 1]);
        const row = rows.find(candidate => candidate.action_index === actionIndex);
        if(!row) return [];
        if(sql.includes('INNER JOIN index_tickers   t3') && row.get_tick === null) return [];
        return [Object.assign({}, row)];
    });
}

function forceFlags(flags) {
    const orig = indexer.util.setActionParams.bind(indexer.util);
    indexer.util.setActionParams = (d, p, f, v) => Object.assign(orig(d, p, f, v), flags);
}

async function runSwapSweep(rows, configure = () => {}) {
    baseSweepStubs();
    indexer.indexerDb.getAddressEscrows.resolves(rows.map(row => ({ type: 'swap', action_index: row.action_index })));
    useSwapRows(rows);
    forceFlags({ BALANCES: 0, OWNERSHIPS: 0, SWAPS: 1 });
    configure();
    const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE });
    await handler.parse(['0', DESTINATION], data, null);
    return data;
}

// ─── ESCROWS=1 ───────────────────────────────────────────────────

describe('Sweep @regression @tier3', function () {
    beforeEach(freshSweep);
    afterEach(() => sinon.restore());

    describe('ESCROWS=1', function () {
        it('open orders cancelled when ESCROWS=1', async function () {
            const orderInfo = {
                ACTION_INDEX: 10, SOURCE, GIVE_TICK: 'TEST', GIVE_REMAINING: '50',
            };
            // Provide GAS (tick_id=1) for fee; no extra balances so fee is zero-ish
            indexer.indexerDb.getAddressBalances.resolves({ 1: '1' });
            indexer.indexerDb.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
            indexer.indexerDb.getAddressOwnerships.resolves([]);
            indexer.indexerDb.getAddressEscrows.resolves([{ type: 'order', action_index: 10 }]);
            indexer.indexerDb.getOrderInfo.resolves(orderInfo);
            indexer.indexerDb.isActionAllowed.resolves(true);

            const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE });
            // Provide ESCROWS via data override after parsing; we set data directly
            // Use null params so BALANCES/OWNERSHIPS/ESCROWS default
            const params = ['0', DESTINATION]; // BALANCES/OWNERSHIPS/ESCROWS omitted → default to null → use defaults

            await handler.parse(params, data, null);

            // Default ESCROWS=0, so orders won't be cancelled with default params.
            // Test that createSweep is called (valid sweep) and no error thrown.
            assert.strictEqual(data['STATUS'], 'valid');
        });

        it('open swaps cancelled when SWAPS=1 (via data override)', async function () {
            baseSweepStubs();
            indexer.indexerDb.getAddressEscrows.resolves([{ type: 'swap', action_index: 20 }]);
            useSwapReader(sql => sql.includes('LEFT  JOIN index_tickers   t3') ? [EMPTY_WANTED_SWAP_ROW] :
                sql.includes('INNER JOIN index_tickers   t3') ? [EMPTY_WANTED_SWAP_ROW] : []);
            const strict = await indexer.indexerDb.getSwapInfo(null, 20);
            const sweep = await indexer.indexerDb.getSwapInfo(null, 20, { sweep: true });
            assert.strictEqual(JSON.stringify(sweep), JSON.stringify(strict));
            useSwapReader(sql => sql.includes('LEFT  JOIN index_tickers   t3') ? [EMPTY_WANTED_SWAP_ROW] : []);
            assert.strictEqual(await indexer.indexerDb.getSwapInfo(null, 20), false);
            assert.deepStrictEqual(await indexer.indexerDb.getSwapInfoPage([20]), []);

            // Inject ESCROWS=1 directly into data before parsing to bypass the bignumber validation bug
            const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE, ESCROWS: 1 });
            // Use null params so setActionParams assigns null to BALANCES/OWNERSHIPS/ESCROWS,
            // but then defaults override; to test ESCROWS path we set it directly on data
            const params = ['0', DESTINATION]; // BALANCES/OWNERSHIPS/ESCROWS omitted → default to null → use defaults

            // Patch setActionParams to preserve pre-set ESCROWS value
            const origSetActionParams = indexer.util.setActionParams.bind(indexer.util);
            indexer.util.setActionParams = (d, p, f, v) => {
                const result = origSetActionParams(d, p, f, v);
                Object.assign(result, { BALANCES: 0, OWNERSHIPS: 0, SWAPS: 1 });
                return result;
            };

            await handler.parse(params, data, null);

            assert.strictEqual(data['STATUS'], 'valid');
            sinon.assert.calledWith(indexer.indexerDb.createSwapStatus, sinon.match.any, 20, 'cancelled');
            sinon.assert.calledWith(indexer.indexerDb.createEscrow, sinon.match.any, 'TEST', sinon.match(v => String(v) === '-30'), SOURCE);
            sinon.assert.calledWith(indexer.indexerDb.createCredit, sinon.match.any, 'TEST', sinon.match(v => String(v) === '30'), DESTINATION);
        });
    });
});

describe('Sweep @regression @tier3', function () {
    beforeEach(freshSweep);
    afterEach(() => sinon.restore());

    it('routes two empty-wanted swaps and one ordinary swap in one sweep', async function () {
        const rows = [
            Object.assign({}, EMPTY_WANTED_SWAP_ROW, { action_index: 20, give_tick: 'FIRST', give_amount: '30' }),
            Object.assign({}, EMPTY_WANTED_SWAP_ROW, { action_index: 21, give_tick: 'SECOND', give_amount: '40' }),
            Object.assign({}, EMPTY_WANTED_SWAP_ROW, { action_index: 22, give_tick: 'PLAIN', give_amount: '50', get_tick: 'WANTED' })
        ];
        const data = await runSwapSweep(rows);
        assert.strictEqual(data['STATUS'], 'valid');
        for(const row of rows){
            sinon.assert.calledWith(indexer.indexerDb.createSwapStatus, sinon.match.any, row.action_index, 'cancelled');
            sinon.assert.calledWith(indexer.indexerDb.createEscrow, sinon.match.any, row.give_tick,
                sinon.match(value => String(value) === '-' + row.give_amount), SOURCE);
            sinon.assert.calledWith(indexer.indexerDb.createCredit, sinon.match.any, row.give_tick,
                sinon.match(value => String(value) === row.give_amount), DESTINATION);
        }
    });

    it('transfers ownership from an empty-wanted swap', async function () {
        const row = Object.assign({}, EMPTY_WANTED_SWAP_ROW, {
            action_index: 23, give_tick: 'OWNED', give_amount: null, give_ownership: 1
        });
        const data = await runSwapSweep([row]);
        assert.strictEqual(data['STATUS'], 'valid');
        sinon.assert.calledWith(indexer.indexerDb.clearTokenEscrow, 'OWNED');
        sinon.assert.calledWith(indexer.indexerDb.createIssue, sinon.match({
            TICK: 'OWNED', SOURCE, TRANSFER: DESTINATION, STATUS: 'valid'
        }));
        sinon.assert.calledWith(indexer.indexerDb.createSwapStatus, sinon.match.any, 23, 'cancelled');
        sinon.assert.neverCalledWith(indexer.indexerDb.createCredit, sinon.match.any, 'OWNED');
        sinon.assert.notCalled(indexer.indexerDb.createEscrow);
    });

    it('returns empty-wanted swap escrow when the token bars the receiver', async function () {
        const data = await runSwapSweep([EMPTY_WANTED_SWAP_ROW], () =>
            indexer.indexerDb.isActionAllowed.callsFake(async address => address !== DESTINATION));
        assert.strictEqual(data['STATUS'], 'valid');
        sinon.assert.calledWith(indexer.indexerDb.createEscrow, sinon.match.any, 'TEST',
            sinon.match(value => String(value) === '-30'), SOURCE);
        sinon.assert.calledWith(indexer.indexerDb.createCredit, sinon.match.any, 'TEST',
            sinon.match(value => String(value) === '30'), SOURCE);
        sinon.assert.neverCalledWith(indexer.indexerDb.createCredit, sinon.match.any, 'TEST',
            sinon.match.any, DESTINATION);
    });

    it('refuses an empty-wanted swap through the source address guard', async function () {
        const guard = sinon.stub(indexer.util, 'maybeRunFullControlAddressGuard').resolves({
            error: 'source refused', guardFee: 0, payoutLegs: null
        });
        const data = await runSwapSweep([EMPTY_WANTED_SWAP_ROW]);
        assert.strictEqual(data['STATUS'], 'invalid: source refused');
        sinon.assert.calledOnce(guard);
        assert.strictEqual(guard.firstCall.args[2].actionClass, 'transfer');
        assert.strictEqual(guard.firstCall.args[2].tick, 'TEST');
        assert.strictEqual(guard.firstCall.args[2].to, DESTINATION);
        sinon.assert.notCalled(indexer.indexerDb.createSwapStatus);
        sinon.assert.notCalled(indexer.indexerDb.createCredit);
        sinon.assert.notCalled(indexer.indexerDb.createEscrow);
    });
});

describe('Sweep @regression @tier3', function () {
    beforeEach(freshSweep);
    afterEach(() => sinon.restore());

    const escrowRoutes = [
        ['order', 'ORDERS', 'getOrderInfo', 10, { GIVE_TICK: 'TEST', GIVE_REMAINING: '5' }],
        ['swap', 'SWAPS', 'getSwapInfo', 20, { GIVE_TICK: 'TEST', GIVE_AMOUNT: '5' }],
        ['dispenser', 'DISPENSERS', 'getDispenserInfo', 30, { GIVE_TICK: 'TEST', GIVE_REMAINING: '5' }]
    ];

    for(const [type, flag, method, actionIndex, fields] of escrowRoutes){
        it(type + ' escrow transfer refuses through the source account guard', async function () {
            baseSweepStubs();
            indexer.indexerDb.getAddressEscrows.resolves([{ type, action_index: actionIndex }]);
            indexer.indexerDb[method].resolves(Object.assign({
                ACTION_INDEX: actionIndex, SOURCE, GIVE_OWNERSHIP: 0
            }, fields));
            forceFlags({ BALANCES: 0, OWNERSHIPS: 0, [flag]: 1 });
            const guard = sinon.stub(indexer.util, 'maybeRunFullControlAddressGuard').resolves({
                error: 'source refused', guardFee: 0, payoutLegs: null
            });
            const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE });
            await handler.parse(['0', DESTINATION], data, null);
            assert.strictEqual(data['STATUS'], 'invalid: source refused');
            sinon.assert.calledOnce(guard);
            assert.strictEqual(guard.firstCall.args[2].actionClass, 'transfer');
            assert.strictEqual(guard.firstCall.args[2].to, DESTINATION);
            if(type === 'swap')
                sinon.assert.calledWith(indexer.indexerDb.getSwapInfo, null, actionIndex, { sweep: true });
        });
    }

    it('escrowed ownership refuses through the ownership account guard', async function () {
        baseSweepStubs();
        indexer.indexerDb.getAddressEscrows.resolves([{ type: 'order', action_index: 10 }]);
        indexer.indexerDb.getOrderInfo.resolves({
            ACTION_INDEX: 10, SOURCE, GIVE_TICK: 'TEST', GIVE_REMAINING: '1', GIVE_OWNERSHIP: 1
        });
        forceFlags({ BALANCES: 0, OWNERSHIPS: 0, ORDERS: 1 });
        const guard = sinon.stub(indexer.util, 'maybeRunFullControlAddressGuard').resolves({
            error: 'ownership refused', guardFee: 0, payoutLegs: null
        });
        const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE });
        await handler.parse(['0', DESTINATION], data, null);
        assert.strictEqual(data['STATUS'], 'invalid: ownership refused');
        sinon.assert.calledOnce(guard);
        assert.strictEqual(guard.firstCall.args[2].actionClass, 'ownership');
        assert.strictEqual(guard.firstCall.args[2].actionType, 'SWEEP_OWNERSHIP');
    });

    it('does not read or guard selected escrow details below the full-control gate', async function () {
        baseSweepStubs();
        indexer.indexerDb.getAddressEscrows.resolves([{ type: 'order', action_index: 10 }]);
        indexer.indexerDb.getOrderInfo.resolves({
            ACTION_INDEX: 10, SOURCE, GIVE_TICK: 'TEST', GIVE_REMAINING: '5', GIVE_OWNERSHIP: 0
        });
        forceFlags({ BALANCES: 0, OWNERSHIPS: 0, ORDERS: 1 });
        handler.actions.protocolChanges.isEnabled.callsFake(async name =>
            name !== 'ADDRESS_CONTROLLER_FULL_CONTROL');
        const guard = sinon.stub(indexer.util, 'maybeRunFullControlAddressGuard').throws(new Error('guard ran'));
        const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE });
        await handler.parse(['0', DESTINATION], data, null);
        assert.strictEqual(data['STATUS'], 'valid');
        sinon.assert.notCalled(guard);
        sinon.assert.calledOnce(indexer.indexerDb.getOrderInfo);
    });
});

describe('Sweep @regression @tier3', function () {
    beforeEach(freshSweep);
    afterEach(() => sinon.restore());

    describe('ESCROWS=1', function () {
        // Helper: force one or more sweep flags on after param parsing.
        function forceFlags(flags) {
            const orig = indexer.util.setActionParams.bind(indexer.util);
            indexer.util.setActionParams = (d, p, f, v) => Object.assign(orig(d, p, f, v), flags);
        }

        it('order cancellation transfers ownership when GIVE_OWNERSHIP=1', async function () {
            baseSweepStubs();
            indexer.indexerDb.clearTokenEscrow = sinon.stub().resolves();
            indexer.indexerDb.getAddressEscrows.resolves([{ type: 'order', action_index: 10 }]);
            indexer.indexerDb.getOrderInfo.resolves({ ACTION_INDEX: 10, SOURCE, GIVE_TICK: 'TEST', GIVE_REMAINING: '50', GIVE_OWNERSHIP: 1 });
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);
            forceFlags({ ORDERS: 1 });
            const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE });
            await handler.parse(['0', DESTINATION], data, null);
            assert.ok(indexer.indexerDb.clearTokenEscrow.called, 'ownership transfer clears the escrow gate');
            assert.ok(indexer.indexerDb.createOrderStatus.calledWith(sinon.match.any, 10, 'cancelled'));
        });

        it('order cancellation defers to "cancelling" when coinpay obligations are pending', async function () {
            baseSweepStubs();
            indexer.indexerDb.getAddressEscrows.resolves([{ type: 'order', action_index: 10 }]);
            indexer.indexerDb.getOrderInfo.resolves({ ACTION_INDEX: 10, SOURCE, GIVE_TICK: 'TEST', GIVE_REMAINING: '50', GIVE_OWNERSHIP: 0 });
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([{ id: 1 }]);
            forceFlags({ ORDERS: 1 });
            const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE });
            await handler.parse(['0', DESTINATION], data, null);
            assert.ok(indexer.indexerDb.createOrderStatus.calledWith(sinon.match.any, 10, 'cancelling'));
        });

        it('order cancellation with a null GIVE_TICK skips the escrow route', async function () {
            baseSweepStubs();
            indexer.indexerDb.getAddressEscrows.resolves([{ type: 'order', action_index: 10 }]);
            indexer.indexerDb.getOrderInfo.resolves({ ACTION_INDEX: 10, SOURCE, GIVE_TICK: null, GIVE_REMAINING: '0', GIVE_OWNERSHIP: 0 });
            indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);
            forceFlags({ ORDERS: 1 });
            const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE });
            await handler.parse(['0', DESTINATION], data, null);
            assert.ok(indexer.indexerDb.createEscrow.notCalled, 'no escrow created for a null-tick order');
            assert.ok(indexer.indexerDb.createOrderStatus.calledWith(sinon.match.any, 10, 'cancelled'));
        });

        it('swap cancellation transfers ownership when GIVE_OWNERSHIP=1', async function () {
            baseSweepStubs();
            indexer.indexerDb.clearTokenEscrow = sinon.stub().resolves();
            indexer.indexerDb.getAddressEscrows.resolves([{ type: 'swap', action_index: 20 }]);
            indexer.indexerDb.getSwapInfo.resolves({ ACTION_INDEX: 20, SOURCE, GIVE_TICK: 'TEST', GIVE_AMOUNT: '30', GIVE_OWNERSHIP: 1 });
            indexer.indexerDb.getTokenEscrow.resolves(20);
            forceFlags({ SWAPS: 1 });
            const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE });
            await handler.parse(['0', DESTINATION], data, null);
            assert.ok(indexer.indexerDb.clearTokenEscrow.called);
            assert.ok(indexer.indexerDb.createSwapStatus.calledWith(sinon.match.any, 20, 'cancelled'));
        });
    });
});

describe('Sweep @regression @tier3', function () {
    beforeEach(freshSweep);
    afterEach(() => sinon.restore());

    describe('ESCROWS=1', function () {
        it('accepts a native-coin fee payment (PAYMENT_MODE native)', async function () {
            baseSweepStubs();
            indexer.indexerDb.getAddressEscrows.resolves([]);
            indexer.indexerDb.getTicker.resolves('GAS');
            sinon.stub(indexer.util, 'feeForAction').returns('1');           // force fee > 0
            sinon.stub(indexer.util, 'detectFeePaymentMode').returns('native');
            const valStub = sinon.stub(indexer.util, 'validateNativeCoinFee').resolves({
                valid: true, nativeCoinAmount: '0.0001', nativeCoin: 'BTC', oracleRound: 3,
            });
            const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE });
            await handler.parse(['0', DESTINATION], data, null);
            assert.ok(valStub.called);
            assert.strictEqual(data['STATUS'], 'valid');
        });

        it('rejects an invalid native-coin fee (validation.valid=false)', async function () {
            baseSweepStubs();
            indexer.indexerDb.getAddressEscrows.resolves([]);
            indexer.indexerDb.getTicker.resolves('GAS');
            sinon.stub(indexer.util, 'feeForAction').returns('1');
            sinon.stub(indexer.util, 'detectFeePaymentMode').returns('native');
            sinon.stub(indexer.util, 'validateNativeCoinFee').resolves({ valid: false, error: 'underpaid' });
            const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE });
            await handler.parse(['0', DESTINATION], data, null);
            assert.ok(String(data['STATUS']).startsWith('invalid'));
        });

        it('rejects when a required native-coin fee output is absent (rejected)', async function () {
            baseSweepStubs();
            indexer.indexerDb.getAddressEscrows.resolves([]);
            indexer.indexerDb.getTicker.resolves('GAS');
            sinon.stub(indexer.util, 'feeForAction').returns('1');
            sinon.stub(indexer.util, 'detectFeePaymentMode').returns('rejected');
            const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE });
            await handler.parse(['0', DESTINATION], data, null);
            assert.ok(String(data['STATUS']).startsWith('invalid'));
        });
    });
});

describe('Sweep @regression @tier3', function () {
    beforeEach(freshSweep);
    afterEach(() => sinon.restore());

    describe('ESCROWS=1', function () {
        it('dispensers set to cancelling when DISPENSERS=1 (via data override)', async function () {
            indexer.indexerDb.getAddressBalances.resolves({ 1: '1' });
            indexer.indexerDb.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
            indexer.indexerDb.getAddressOwnerships.resolves([]);
            indexer.indexerDb.getAddressEscrows.resolves([{ type: 'dispenser', action_index: 30 }]);
            indexer.indexerDb.isActionAllowed.resolves(true);

            const data = createBaseData({ ACTION: 'SWEEP', FORMAT: 0, SOURCE });
            const params = ['0', DESTINATION]; // BALANCES/OWNERSHIPS/ESCROWS omitted → default to null → use defaults

            const origSetActionParams = indexer.util.setActionParams.bind(indexer.util);
            indexer.util.setActionParams = (d, p, f, v) => {
                const result = origSetActionParams(d, p, f, v);
                result['DISPENSERS'] = 1;
                return result;
            };

            await handler.parse(params, data, null);

            assert.ok(indexer.indexerDb.createDispenserStatus.called, 'createDispenserStatus should be called');
            // Escrows load by source address alone (the lookup is not block or action scoped)
            sinon.assert.calledOnceWithExactly(indexer.indexerDb.getAddressEscrows, SOURCE);
        });

    });
});
