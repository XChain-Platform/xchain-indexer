/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************/

'use strict';

const assert = require('assert');

const settle = require('../../../../src/actions/deploy/settle.js');
const Utility = require('../../../../src/utility.js');
const ProtocolChanges = require('../../../../src/protocol_changes.js');
const { UNARMED } = require('../../../../src/protocol_changes/core.js');

const GATE = 'deploy_failed_run_fee_activation.DEPLOY_FAILED_RUN_FEE_ACTIVATION';
const GAS_CEILING_GATE = 'gas_ceiling_exhausted_heights.GAS_CEILING_EXHAUSTED_ACTIVATION';
const SOURCE = 'source';
const GAS = 'XCHAIN';
const TICK_ID = 7;

function handler(held, network = 'regtest'){
    const util = new Utility();
    const debits = [];
    let reads = 0;
    util.processTransactionLedgerChanges = async (db, data, credits, rows) => debits.push(...rows);
    util.addAddressTicker = () => {};
    util.getTickersList = () => [];
    util.getAddressesList = () => ({});
    return {
        util, debits, reads: () => reads,
        config: { NETWORK: network, COIN: 'BTC' },
        indexerDb: {
            getAddressBalances: async () => { reads++; return held; },
            updateBalances: async () => {},
            updateTokens: async () => {},
        },
        mapper: { createMappings: async () => {} },
    };
}

function failedRun(over = {}){
    return Object.assign({
        data: { SOURCE, BLOCK_INDEX: 3 },
        gas: GAS,
        fee: '2',
        pendingDebits: [],
        error: 'invalid: constructor failed: error: stop',
        vmRan: true,
        landedPending: false,
        tokenInfo: { TICK_ID },
        feePaymentMode: 2,
    }, over);
}

async function write(held, over, network){
    const h = handler(held, network);
    const run = failedRun(over);
    await settle.writeLedger(h, run);
    return { h, run };
}

describe('DEPLOY failed constructor fee gate @regression @tier1', function () {
    it('uses the v1.0.13 public heights and is active from regtest genesis', function () {
        const table = ProtocolChanges.get(GATE);
        const heights = {
            mainnet: { BTC: 982272, LTC: 3238988, DOGE: 6520420 },
            testnet: { BTC: 169121, LTC: 5206175, DOGE: 68219171 },
        };
        for(const [network, coins] of Object.entries(heights)){
            assert.strictEqual(table[network], UNARMED, network);
            for(const [coin, height] of Object.entries(coins)){
                assert.strictEqual(table[coin + ':' + network], height, coin + ':' + network);
                assert.strictEqual(ProtocolChanges.registry.activeAt(GATE, network, coin, height - 1, null), false);
                assert.strictEqual(ProtocolChanges.registry.activeAt(GATE, network, coin, height, null), true);
            }
        }
        assert.strictEqual(ProtocolChanges.registry.activeAt(GATE, 'regtest', 'BTC', 0, null), true);
        const ceiling = ProtocolChanges.get(GAS_CEILING_GATE);
        for(const network of ['mainnet', 'testnet']){
            for(const coin of ['BTC', 'LTC', 'DOGE'])
                assert.ok(table[coin + ':' + network] >= ceiling[coin + ':' + network],
                    coin + ':' + network + ' cannot bill before constructor gas is clamped');
        }
        assert.ok(table.regtest >= ceiling.regtest, 'regtest cannot bill before constructor gas is clamped');
    });

    it('charges the settled fee after the VM failed and exposes the dry-run debit', async function () {
        const data = { SOURCE, BLOCK_INDEX: 3, DRY_RUN: true };
        const { h, run } = await write({ [TICK_ID]: '5' }, { data });
        assert.deepStrictEqual(h.debits, [[GAS, '2', SOURCE]]);
        assert.strictEqual(h.reads(), 1);
        assert.strictEqual(run.data.PROBE_SETTLED_GAS_FEE, '2');
    });

    it('caps the fee after reserving same-action pending debits', async function () {
        const data = { SOURCE, BLOCK_INDEX: 3, DRY_RUN: true };
        const pendingDebits = [[GAS, '1', SOURCE]];
        const { h, run } = await write({ [TICK_ID]: '3' }, { data, fee: '5', pendingDebits });
        assert.deepStrictEqual(h.debits.map(d => [d[0], h.util.bcstr(d[1]), d[2]]),
            [[GAS, '1', SOURCE], [GAS, '2', SOURCE]]);
        assert.strictEqual(run.data.PROBE_SETTLED_GAS_FEE, '3');
    });

    it('keeps pre-VM rejects, native payment and below-gate networks free', async function () {
        for(const item of [
            { over: { vmRan: false }, network: 'regtest' },
            { over: { feePaymentMode: 1 }, network: 'regtest' },
            { over: {}, network: 'mainnet' },
        ]){
            const { h } = await write({ [TICK_ID]: '5' }, item.over, item.network);
            assert.deepStrictEqual(h.debits, [], item.network + JSON.stringify(item.over));
            assert.strictEqual(h.reads(), 0);
        }
    });

    it('leaves the existing successful-deploy debit unchanged', async function () {
        const success = { error: null, vmRan: true, fee: '2' };
        const below = await write({ [TICK_ID]: '0.5' }, success, 'mainnet');
        assert.deepStrictEqual(below.h.debits, [[GAS, '2', SOURCE]]);
        assert.strictEqual(below.h.reads(), 0);
        const armed = await write({ [TICK_ID]: '5' }, success);
        assert.deepStrictEqual(armed.h.debits, [[GAS, '2', SOURCE]]);
        assert.strictEqual(armed.h.reads(), 1, 'the successful-deploy fee cap reads the balance once');
    });
});
