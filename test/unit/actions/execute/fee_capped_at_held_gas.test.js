/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 * test/unit/actions/execute/fee_capped_at_held_gas.test.js
 *
 * execute_fee_cap_activation. An EXECUTE is admitted on the VM_EXECUTE_BASE floor and metered
 * against the protocol ceiling, so its metered fee can exceed the caller's GAS. From the
 * activation the settled debit is capped at the caller's held balance (floored at zero), the
 * run's outcome and metered gas stand, and the debit never drives the balance negative. Below it
 * the full metered fee is debited and no balance is read: a later action in the same block can
 * re-credit the caller, and the state commitment reads end-of-block nets, so such a block
 * commits with the uncapped debit and must replay the same.
 */
'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert  = require('assert');
const settle  = require('../../../../src/actions/execute/settle.js');
const Utility = require('../../../../src/utility.js');
const gateRegistry = require('../../../../src/consensus/gate_registry');

const GATE = 'execute_fee_cap_activation.EXECUTE_FEE_CAP_ACTIVATION';
const ENV = 'XC_EXECUTE_FEE_CAP_REGTEST_ACTIVATION';
const TICK_ID = 7;

// The handler `this` settleExecution runs with: a real Utility for the amount math, the
// ledger write captured instead of applied, and the caller's held balances served from `held`.
function handler(held, network){
    const util = new Utility();
    const debits = [];
    util.processTransactionLedgerChanges = async (db, data, c, d) => { debits.push(...d); };
    util.getTickersList = () => [];
    util.getAddressesList = () => ({});
    util.addAddressTicker = () => {};
    const executions = [];
    const feeRecords = [];
    let reads = 0;
    return {
        debits, executions, feeRecords, reads: () => reads,
        util,
        config: { GAS_PRICE: '0.00001', NETWORK: network || 'regtest', COIN: 'BTC' },
        mapper: { createMappings: async () => {} },
        indexerDb: {
            getAddressBalances: async () => { reads++; return held; },
            createContractExecution: async (row) => { executions.push(row); },
            createFeeRecord: async (row) => { feeRecords.push(row); },
            updateBalances: async () => {},
            updateTokens: async () => {},
        },
    };
}

function ctx(over){
    return Object.assign({
        data: { SOURCE: 'caller', ACTION_INDEX: 5, BLOCK_INDEX: 3, METHOD: 'burn', CONTRACT_ACTION_INDEX: 2 },
        error: null, skipFee: false, feePaymentMode: 2,
        tokenInfo: { TICK_ID }, gas: 'XCHAIN',
        gasUsed: 1000000, execCeiling: 1000000, nestedGasUnused: 0,
        vmError: 'out_of_resource: gas limit exceeded', emittedCount: 0,
    }, over || {});
}

async function debitFor(held, over, network){
    const h = handler(held, network);
    const c = ctx(over);
    await settle.settleExecution.call(h, c);
    return { h, c, debit: h.debits.length ? h.util.bcstr(h.debits[0][1]) : null };
}

describe('EXECUTE fee cap gate @regression @tier1', function(){
    let saved;
    beforeEach(() => { saved = process.env[ENV]; });
    afterEach(() => { if(saved === undefined) delete process.env[ENV]; else process.env[ENV] = saved; });

    it('unarmed: the full metered fee is debited and no balance is read', async function(){
        delete process.env[ENV];
        const { h, debit } = await debitFor({ [TICK_ID]: '0.02' });
        assert.strictEqual(debit, '10');
        assert.strictEqual(h.reads(), 0);
    });

    it('armed: a run metered past the caller\'s balance debits only the balance', async function(){
        process.env[ENV] = 'armed';
        const data = { SOURCE: 'caller', ACTION_INDEX: 5, BLOCK_INDEX: 3, METHOD: 'burn',
            CONTRACT_ACTION_INDEX: 2, DRY_RUN: true };
        const { h, c, debit } = await debitFor({ [TICK_ID]: '0.02' }, { data });
        assert.strictEqual(debit, '0.02', 'metered 10 XCHAIN, held 0.02');
        assert.strictEqual(h.util.bcstr(h.feeRecords[0].AMOUNT), debit,
            'fee history records the capped bill, not the uncapped meter');
        assert.strictEqual(c.data.PROBE_SETTLED_GAS_FEE, debit, 'probe reports the exact capped debit');
        assert.strictEqual(c.data.STATUS, 'out_of_resource', 'the outcome stands');
        assert.strictEqual(h.executions[0].GAS_USED, 1000000, 'the record keeps the metered gas');
    });

    // The verifier's v_neg_gas_recredit block: the caller holds 0.02, overspends, and a SEND
    // later in the same block credits it 20. The end-of-block net is what the state commitment
    // reads, so develop commits 10.02; the armed cap commits 20.
    it('a same-block re-credit ends at 10.02 unarmed (as develop) and 20 armed', async function(){
        const endOfBlock = (debit) => new Utility().bcstr(new Utility().bcadd(new Utility().bcsub('0.02', debit, 8), '20', 8));
        delete process.env[ENV];
        assert.strictEqual(endOfBlock((await debitFor({ [TICK_ID]: '0.02' })).debit), '10.02');
        process.env[ENV] = 'armed';
        assert.strictEqual(endOfBlock((await debitFor({ [TICK_ID]: '0.02' })).debit), '20');
    });
});

describe('EXECUTE fee cap gate: armed edges @regression @tier1', function(){
    let saved;
    beforeEach(() => { saved = process.env[ENV]; });
    afterEach(() => { if(saved === undefined) delete process.env[ENV]; else process.env[ENV] = saved; });

    it('armed: no GAS left, or no gas row at all, is billed zero', async function(){
        process.env[ENV] = 'armed';
        assert.strictEqual((await debitFor({ [TICK_ID]: '0' })).debit, '0');
        assert.strictEqual((await debitFor({})).debit, '0');
    });

    it('armed: a covered fee is billed in full', async function(){
        process.env[ENV] = 'armed';
        const live = await debitFor({ [TICK_ID]: '50' }, { gasUsed: 600, vmError: null });
        assert.strictEqual(live.debit, '0.006');
        assert.strictEqual(live.c.data.PROBE_SETTLED_GAS_FEE, undefined,
            'decoded transactions do not carry probe-only fields');
    });

    it('armed at a height: blocks below it debit the full fee', async function(){
        process.env[ENV] = '4';
        assert.strictEqual((await debitFor({ [TICK_ID]: '0.02' }, { data: { SOURCE: 'caller', ACTION_INDEX: 5, BLOCK_INDEX: 3 } })).debit, '10');
        assert.strictEqual((await debitFor({ [TICK_ID]: '0.02' }, { data: { SOURCE: 'caller', ACTION_INDEX: 5, BLOCK_INDEX: 4 } })).debit, '0.02');
    });

    it('inactive (testnet below its armed height, mainnet where its row is not yet reached): the full metered fee is debited', async function(){
        process.env[ENV] = 'armed';
        assert.strictEqual((await debitFor({ [TICK_ID]: '0.02' }, null, 'testnet')).debit, '10', 'testnet');
        const live = gateRegistry.activeAt(GATE, 'mainnet', 'BTC', 3, null);
        assert.strictEqual((await debitFor({ [TICK_ID]: '0.02' }, null, 'mainnet')).debit, live ? '0.02' : '10', 'mainnet');
    });

    it('native-coin payment, a system-injected run and a refused EXECUTE never read or debit GAS', async function(){
        process.env[ENV] = 'armed';
        for(const over of [{ feePaymentMode: 1 }, { skipFee: true }, { error: 'invalid: insufficient funds (GAS)' }]){
            const { h } = await debitFor(null, over);
            assert.strictEqual(h.debits.length, 0);
            assert.strictEqual(h.reads(), 0);
        }
    });
});

describe('EXECUTE dry-run settled gas probe @regression @tier1', function(){
    let saved;
    beforeEach(() => { saved = process.env[ENV]; });
    afterEach(() => { if(saved === undefined) delete process.env[ENV]; else process.env[ENV] = saved; });

    const dryData = () => ({ SOURCE: 'caller', ACTION_INDEX: 5, BLOCK_INDEX: 3, METHOD: 'burn',
        CONTRACT_ACTION_INDEX: 2, DRY_RUN: true });

    it('a failed but charged run reports the full metered debit below the cap gate', async function(){
        delete process.env[ENV];
        const { c, debit } = await debitFor({ [TICK_ID]: '0.02' }, { data: dryData() });
        assert.strictEqual(debit, '10');
        assert.notStrictEqual(c.data.STATUS, 'valid');
        assert.strictEqual(c.data.PROBE_SETTLED_GAS_FEE, debit);
    });

    it('a native-paid, system-injected or refused run reports no settled gas', async function(){
        process.env[ENV] = 'armed';
        for(const over of [{ feePaymentMode: 1 }, { skipFee: true }, { error: 'invalid: insufficient funds (GAS)' }]){
            const { h, c } = await debitFor({ [TICK_ID]: '50' }, Object.assign({ data: dryData() }, over));
            assert.strictEqual(h.debits.length, 0);
            assert.strictEqual(c.data.PROBE_SETTLED_GAS_FEE, undefined, JSON.stringify(over));
        }
    });
});
