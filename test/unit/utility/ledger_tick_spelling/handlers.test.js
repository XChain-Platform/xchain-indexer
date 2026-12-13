'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// Each handler that stages more than one leg of a token for one address drives the real
// settle step into the shared writer: above the activation the legs add, below it the
// legacy handling stands. The bulk SEND writer agrees with the legacy SEND writer above it.

const assert = require('assert');
const orderSettle = require('../../../../src/actions/order/settle.js');
const swapSettle = require('../../../../src/actions/swap/settle.js');
const airdropSettle = require('../../../../src/actions/airdrop/settle.js');
const dividendSettle = require('../../../../src/actions/dividend/settle.js');
const Send = require('../../../../src/actions/send/index.js');
const { FOO_ID, GAS_ID, ledgerWorld, held } = require('./helpers/ledger_world.js');

const BELOW = { network: 'testnet' };
const DATA = { ACTION_INDEX: 2, SOURCE: 'S', BLOCK_INDEX: 100 };
const GAS_FEE = { AMOUNT: '0.1', TICK: 'XCHAIN', SOURCE: 'S', METHOD: 1, PAYMENT_MODE: 2 };
const NO_FEE = { AMOUNT: '0' };
const mapper = { createMappings: async () => {} };

function mixin(db, methods){
    return Object.assign({}, methods, { indexerDb: db, util: db.util, config: db.config, mapper });
}

// A principal and the gas fee on the gas tick: ORDER and SWAP escrow 50.
async function settleMarket(settle, world){
    const db = ledgerWorld(world);
    const data = Object.assign({}, DATA, { GIVE_TICK: 'xchain', GIVE_AMOUNT: '50' });
    await settle.settleLedger({ indexerDb: db, util: db.util, config: db.config },
        { data, fees: Object.assign({}, GAS_FEE), guardFee: '0', status: 'valid', format: 0,
          isNativeCoinGive: false, isOwnershipGive: false });
    return db;
}

// Two AIRDROP legs of FOO.
async function settleAirdrop(world){
    const db = ledgerWorld(world);
    const handler = mixin(db, airdropSettle);
    const data = Object.assign({}, DATA);
    const ctx = { fees: Object.assign({}, NO_FEE), debits: [], credits: [], gasTick: 'XCHAIN' };
    await handler.settleAirdropLeg({ TICK: 'FOO', AMOUNT: '10', DEBIT: '10' }, data, ctx, null, ['B'], '0');
    await handler.settleAirdropLeg({ TICK: '^' + FOO_ID, AMOUNT: '1', DEBIT: '1' }, data, ctx, null, ['C'], '0');
    await handler.finishAirdrop(data, ctx);
    return db;
}

// A DIVIDEND paid in the gas tick, with the gas fee.
async function settleDividend(world){
    const db = ledgerWorld(world);
    const handler = mixin(db, dividendSettle);
    await handler.applyDividendLedger(Object.assign({}, DATA),
        { DIVIDEND_TICK: 'xchain', DEBIT: '50', SOURCE: 'S' }, Object.assign({}, GAS_FEE), { B: '50' }, 'XCHAIN', '0');
    return db;
}

function sendHandler(db){
    const util = Object.create(db.util);
    util.processDispenserSends = async () => {};
    return Object.assign(Object.create(Send.prototype),
        { indexerDb: db, util, config: db.config, actions: {}, mapper });
}

// Two SEND legs of FOO from one source; `recipients` names the two destinations.
async function settleSend(world, bulk, recipients = ['B', 'C']){
    const db = ledgerWorld(world);
    const ctx = {
        bulk,
        credits: [['FOO', '10', recipients[0]], ['foo', '1', recipients[1]]],
        debits:  [['FOO', '10', 'S'], ['foo', '1', 'S']]
    };
    if(bulk){
        const addressIds = new Map();
        for(const name of ['S'].concat(recipients)) addressIds.set(name, await db.createAddress(name));
        const info = { TICK_ID: FOO_ID, DECIMALS: 8, TICK: 'FOO' };
        Object.assign(ctx, { ticks: { FOO: info, foo: info }, addressIds, sendRows: [] });
    }
    await Send.prototype.finishSend.call(sendHandler(db), Object.assign({}, DATA), ctx);
    return db;
}

describe('ledger writer: ORDER, SWAP, AIRDROP and DIVIDEND legs merged by resolved ids', function () {
    for(const [name, settle] of [['ORDER', orderSettle], ['SWAP', swapSettle]]){
        it(name + ' debits the principal and the gas fee as one row and escrows the principal', async function () {
            const db = await settleMarket(settle);
            assert.deepStrictEqual(held(db, 'debits', 'S', GAS_ID), { rows: 1, amount: 50.1 });
            assert.deepStrictEqual(held(db, 'escrows', 'S', GAS_ID), { rows: 1, amount: 50 });
        });

        it(name + ' keeps the legacy fee row handling below the activation', async function () {
            const db = await settleMarket(settle, BELOW);
            assert.deepStrictEqual(held(db, 'debits', 'S', GAS_ID), { rows: 1, amount: 0.1 });
        });
    }

    it('AIRDROP debits both legs from the source', async function () {
        const db = await settleAirdrop();
        assert.deepStrictEqual(held(db, 'debits', 'S', FOO_ID), { rows: 1, amount: 11 });
        assert.strictEqual(held(db, 'credits', 'B', FOO_ID).amount + held(db, 'credits', 'C', FOO_ID).amount, 11);
    });

    it('AIRDROP keeps the legacy row handling below the activation', async function () {
        const db = await settleAirdrop(BELOW);
        assert.deepStrictEqual(held(db, 'debits', 'S', FOO_ID), { rows: 1, amount: 1 });
    });

    it('DIVIDEND debits the payout and the gas fee as one row', async function () {
        const db = await settleDividend();
        assert.deepStrictEqual(held(db, 'debits', 'S', GAS_ID), { rows: 1, amount: 50.1 });
        assert.deepStrictEqual(held(db, 'credits', 'B', GAS_ID), { rows: 1, amount: 50 });
    });

    it('DIVIDEND keeps the legacy fee row handling below the activation', async function () {
        const db = await settleDividend(BELOW);
        assert.deepStrictEqual(held(db, 'debits', 'S', GAS_ID), { rows: 1, amount: 0.1 });
    });

});

describe('ledger writer: SEND legs merged by resolved ids', function () {
    it('legacy SEND debits both legs from the source', async function () {
        const db = await settleSend(undefined, false);
        assert.deepStrictEqual(held(db, 'debits', 'S', FOO_ID), { rows: 1, amount: 11 });
    });

    it('legacy SEND keeps the legacy row handling below the activation', async function () {
        const db = await settleSend(BELOW, false);
        assert.deepStrictEqual(held(db, 'debits', 'S', FOO_ID), { rows: 1, amount: 1 });
    });

    it('bulk SEND writes the same single debit row as the legacy SEND writer', async function () {
        const legacy = await settleSend(undefined, false);
        const bulk = await settleSend(undefined, true);
        for(const [table, address] of [['debits', 'S'], ['credits', 'B'], ['credits', 'C']])
            assert.deepStrictEqual(held(bulk, table, address, FOO_ID), held(legacy, table, address, FOO_ID), table + ' ' + address);
        assert.deepStrictEqual(held(bulk, 'debits', 'S', FOO_ID), { rows: 1, amount: 11 });
    });

    it('bulk SEND credits legs for one resolved recipient as one row, as the legacy writer does', async function () {
        const legacy = await settleSend(undefined, false, ['Bx', 'bX']);
        const bulk = await settleSend(undefined, true, ['Bx', 'bX']);
        assert.deepStrictEqual(held(bulk, 'credits', 'Bx', FOO_ID), { rows: 1, amount: 11 });
        assert.deepStrictEqual(held(legacy, 'credits', 'Bx', FOO_ID), { rows: 1, amount: 11 });
    });

    it('bulk SEND keeps one row per staged spelling below the activation', async function () {
        const db = await settleSend(BELOW, true);
        assert.deepStrictEqual(held(db, 'debits', 'S', FOO_ID), { rows: 2, amount: 11 });
    });
});
