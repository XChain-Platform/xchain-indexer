// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData } = require('../../../../fixtures/mocks');
const { SOURCE, DESTINATION, makeSweepContext } = require('./helpers/sweep_context.js');

let indexer, handler;

function freshSweep(){
    ({ indexer, handler } = makeSweepContext());
}

function setupBalances(network, denied){
    handler.config = Object.assign({}, indexer.config, { NETWORK: network, COIN: 'BTC' });
    indexer.indexerDb.getAddressBalances.resolves({ 1: '10', 2: '25' });
    indexer.indexerDb.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
    indexer.indexerDb.getAddressOwnerships.resolves([]);
    indexer.indexerDb.getAddressEscrows.resolves([]);
    indexer.indexerDb.getTicker.callsFake(async (id) => Number(id) === 1 ? 'GAS' : 'TEST');
    indexer.indexerDb.isActionAllowed.callsFake(async (address, tick) => {
        if(address === SOURCE && tick === null) return true;
        return !(denied && denied(address, tick));
    });
    sinon.stub(indexer.util, 'maybeRunControllerGuard').resolves({ error: null, guardFee: 0 });
}

async function runSweep(network = 'regtest'){
    const data = createBaseData({
        ACTION: 'SWEEP', FORMAT: 0, SOURCE, COIN: 'BTC', BLOCK_INDEX: 100,
    });
    handler.config = Object.assign({}, handler.config, { NETWORK: network, COIN: 'BTC' });
    await handler.parse(['0', DESTINATION], data, null);
    return data;
}

function assertTestStayedAtSource(){
    assert.ok(!indexer.indexerDb.createCredit.calledWith(sinon.match.any, 'TEST', sinon.match.any, DESTINATION));
    assert.ok(!indexer.indexerDb.createDebit.calledWith(sinon.match.any, 'TEST', sinon.match.any, SOURCE));
}

function forceFlags(flags){
    const original = indexer.util.setActionParams.bind(indexer.util);
    indexer.util.setActionParams = (data, params, formats, version) =>
        Object.assign(original(data, params, formats, version), flags);
}

describe('Sweep list and sleep policy @regression @tier3', function () {
    beforeEach(freshSweep);
    afterEach(() => sinon.restore());

    it('keeps legacy movement below the unarmed public-network gate', async function () {
        setupBalances('mainnet', (address, tick) => address === null && tick === 'TEST');
        const data = await runSweep('mainnet');
        assert.strictEqual(data['STATUS'], 'valid');
        assert.ok(indexer.indexerDb.createCredit.calledWith(sinon.match.any, 'TEST', '25', DESTINATION));
        assert.ok(!indexer.indexerDb.isActionAllowed.calledWith(null, 'TEST', 100));
    });

    it('leaves a sleeping tick at SOURCE while other balances still move', async function () {
        setupBalances('regtest', (address, tick) => address === null && tick === 'TEST');
        const data = await runSweep();
        assert.strictEqual(data['STATUS'], 'valid');
        assertTestStayedAtSource();
        assert.ok(indexer.indexerDb.createCredit.calledWith(
            sinon.match.any, 'GAS', sinon.match(value => Number(value) > 0), DESTINATION));
        assert.ok(!indexer.util.maybeRunControllerGuard.calledWith(sinon.match.has('tick', 'TEST')));
    });

    it('leaves a tick at SOURCE when its list blocks SOURCE', async function () {
        setupBalances('regtest', (address, tick) => address === SOURCE && tick === 'TEST');
        await runSweep();
        assertTestStayedAtSource();
        assert.ok(indexer.indexerDb.isActionAllowed.calledWith(SOURCE, 'TEST', 100));
    });

    it('leaves a tick at SOURCE when its list excludes DESTINATION', async function () {
        setupBalances('regtest', (address, tick) => address === DESTINATION && tick === 'TEST');
        await runSweep();
        assertTestStayedAtSource();
        assert.ok(indexer.indexerDb.isActionAllowed.calledWith(DESTINATION, 'TEST', 100));
    });
});

describe('Sweep escrow list and sleep policy @regression @tier3', function () {
    beforeEach(freshSweep);
    afterEach(() => sinon.restore());

    function setupEscrow(type){
        setupBalances('regtest', (address, tick) => address === DESTINATION && tick === 'TEST');
        indexer.indexerDb.getAddressEscrows.resolves([{ type, action_index: 10 }]);
    }

    it('refunds a blocked order balance escrow to its original SOURCE', async function () {
        setupEscrow('order');
        indexer.indexerDb.getOrderInfo.resolves({
            ACTION_INDEX: 10, SOURCE, GIVE_TICK: 'TEST', GIVE_REMAINING: '50', GIVE_OWNERSHIP: 0,
        });
        indexer.indexerDb.getPendingCoinpayObligationsByOrder.resolves([]);
        forceFlags({ ORDERS: 1 });
        await runSweep();
        assert.ok(indexer.indexerDb.createCredit.calledWith(sinon.match.any, 'TEST', '50', SOURCE));
        assert.ok(!indexer.indexerDb.createCredit.calledWith(sinon.match.any, 'TEST', '50', DESTINATION));
    });

    it('refunds a blocked swap balance escrow to its original SOURCE', async function () {
        setupEscrow('swap');
        indexer.indexerDb.getSwapInfo.resolves({
            ACTION_INDEX: 10, SOURCE, GIVE_TICK: 'TEST', GIVE_AMOUNT: '30', GIVE_OWNERSHIP: 0,
        });
        forceFlags({ SWAPS: 1 });
        await runSweep();
        assert.ok(indexer.indexerDb.createCredit.calledWith(sinon.match.any, 'TEST', '30', SOURCE));
        assert.ok(!indexer.indexerDb.createCredit.calledWith(sinon.match.any, 'TEST', '30', DESTINATION));
    });
});
