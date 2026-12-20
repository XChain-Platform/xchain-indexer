// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// The VM's ledger and stake snapshots against a stored TICK spelled like an Object.prototype
// member. Below the TICK own-key activation a plain table drops a __proto__ token and never
// loads metadata for a member-named one; from it every TICK is an own key. Neither path ever
// writes a shared prototype.

'use strict';

process.env.INDEXER_COIN    = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');

const { createMockIndexer } = require('../../../fixtures/mocks');
const vmPart = require('../../../../src/db/database/controllers_vm.js');
const stakePart = require('../../../../src/db/contracts/vm_stake_snapshot.js');

const ARM = 'XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION';
const HOLDER = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH';
const SYMBOLS = { 1: 'TEST', 2: '__proto__', 3: 'constructor' };
const PUBKEY = '02' + 'ab'.repeat(32);

function protoNames(){
    return [Object.prototype, Object, Function.prototype].map((o) => Object.getOwnPropertyNames(o).sort());
}

async function withArm(value, fn){
    const saved = process.env[ARM];
    if(value === undefined) delete process.env[ARM];
    else process.env[ARM] = value;
    try {
        return await fn();
    } finally {
        if(saved === undefined) delete process.env[ARM];
        else process.env[ARM] = saved;
    }
}

// The VM ledger snapshot for HOLDER, who holds one unit of each symbol, read back through JSON
// the way the VM copies a host value.
async function ledgerSnapshot(arm){
    const util = createMockIndexer().util;
    const db = {
        config: { NETWORK: 'regtest', COIN: 'BTC' },
        util,
        getAddressBalances: async () => ({ 1: '1', 2: '2', 3: '3' }),
        getTicker: async (tickId) => SYMBOLS[tickId],
        getTokenInfo: async (symbol) => ({ TICK: symbol, DECIMALS: 0 }),
    };
    const snap = await withArm(arm, () => vmPart.buildVmBalancesAndTokenInfo.call(db, [HOLDER], 100, 7));
    return JSON.parse(JSON.stringify(snap));
}

// The VM stake snapshot of one staker holding each symbol, as the host builds it.
async function stakeSnapshot(arm, decimalStrings){
    const util = createMockIndexer().util;
    const rows = Object.entries(SYMBOLS).map(([tickId, tick]) =>
        ({ action_index: Number(tickId), signing_pubkey_id: 1, pubkey: PUBKEY, tick_id: Number(tickId), tick, amount: tickId,
            activation_block: 1, deactivation_block: null }));
    const db = {
        config: { NETWORK: 'regtest', COIN: 'BTC' },
        util,
        getStatusId: async () => 1,
        doQuery: async () => rows,
        getTokenDecimalPrecision: async () => 0,
    };
    return withArm(arm, () => stakePart.getContractStakeDataForVM.call(db, 9, 100, false, decimalStrings));
}

describe('VM snapshots for a prototype-named stored TICK @regression @tier1', function () {
    it('keeps the plain-table ledger snapshot below the activation', async function () {
        const before = protoNames();
        const snap = await ledgerSnapshot(undefined);

        assert.deepStrictEqual(Object.keys(snap.balances[HOLDER]), ['TEST', 'constructor']);
        assert.deepStrictEqual(Object.keys(snap.tokenInfo), ['TEST']);
        assert.deepStrictEqual(protoNames(), before);
    });

    it('carries every symbol in the ledger snapshot from the activation', async function () {
        const before = protoNames();
        const snap = await ledgerSnapshot('0');

        assert.deepStrictEqual(Object.keys(snap.balances[HOLDER]), ['TEST', '__proto__', 'constructor']);
        assert.strictEqual(snap.balances[HOLDER]['__proto__'], '2');
        assert.deepStrictEqual(Object.keys(snap.tokenInfo), ['TEST', '__proto__', 'constructor']);
        assert.strictEqual(snap.tokenInfo['constructor'].TICK, 'constructor');
        assert.deepStrictEqual(protoNames(), before);
    });

    it('keeps the plain-table stake snapshot below the activation', async function () {
        const before = protoNames();
        for(const strings of [false, true]){
            const snap = await stakeSnapshot(undefined, strings);
            assert.deepStrictEqual(Object.keys(snap.totalByTick), ['TEST', 'constructor'], String(strings));
            assert.deepStrictEqual(Object.keys(snap.stakersByTick), ['TEST', 'constructor'], String(strings));
            // The __proto__ total re-parents the plain table onto the bignumber it held.
            assert.strictEqual(Object.getPrototypeOf(snap.totalByTick) === Object.prototype, strings, String(strings));
        }
        assert.deepStrictEqual(protoNames(), before);
    });

    it('carries a __proto__ token\'s total and stakers from the activation', async function () {
        const before = protoNames();
        for(const strings of [false, true]){
            const snap = JSON.parse(JSON.stringify(await stakeSnapshot('0', strings)));
            assert.deepStrictEqual(Object.keys(snap.totalByTick), ['TEST', '__proto__', 'constructor'], String(strings));
            const total = snap.totalByTick['__proto__'];
            assert.strictEqual(typeof total === 'object' ? total.value : total, '2', String(strings));
            assert.deepStrictEqual(snap.stakersByTick['__proto__'].map((s) => s.pubkey), [PUBKEY], String(strings));
        }
        assert.deepStrictEqual(protoNames(), before);
    });
});
