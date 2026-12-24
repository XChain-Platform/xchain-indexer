// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const assert = require('assert');
const Utility = require('../../../../src/utility.js');
const settle = require('../../../../src/actions/deploy/settle.js');
const registry = require('../../../../src/consensus/gate_registry');

function fixture(held = '5', network = 'regtest', overrides = {}){
    const util = new Utility();
    const debits = [], executions = [], reads = [];
    const balances = { 7: held };
    util.processTransactionLedgerChanges = async (db, data, credits, rows) => debits.push(...rows);
    util.addAddressTicker = () => {};
    util.getTickersList = () => [];
    util.getAddressesList = () => ({});
    const deploy = {
        util, config: { NETWORK: network, COIN: 'BTC', GAS_PRICE: '0.00001' },
        actions: { protocolChanges: { isEnabled: async () => true } },
        mapper: { createMappings: async () => {} },
        indexerDb: {
            getAddressBalances: async (...args) => { reads.push(args); return balances; },
            createContractExecution: async row => executions.push(row),
            updateBalances: async () => {}, updateTokens: async () => {}
        }
    };
    const run = Object.assign({
        data: { SOURCE: 'payer', BLOCK_INDEX: 0, ACTION_INDEX: 2, DRY_RUN: true },
        gas: 'XCHAIN', tokenInfo: { TICK_ID: 7 }, pendingDebits: [],
        feePaymentMode: 2, totalGas: 200000, gasCost: 100, chunkByteGas: 0,
        nestedGasUnused: 0, status: 'valid'
    }, overrides);
    return { deploy, run, debits, executions, reads, balances };
}

async function settled(held, network, overrides){
    const f = fixture(held, network, overrides);
    settle.settleGas(f.deploy, f.run);
    await settle.writeExecutionRecord(f.deploy, f.run);
    await settle.writeLedger(f.deploy, f.run);
    f.fee = f.deploy.util.bcstr(f.run.fee);
    return f;
}

describe('DEPLOY fee settlement balance accounting', function(){
    it('registers boundary-exact v1.0.13 public gates and a genesis regtest gate', function(){
        const key = 'deploy_fee_cap_activation.DEPLOY_FEE_CAP_ACTIVATION';
        const heights = {
            mainnet: { BTC: 982200, LTC: 3238700, DOGE: 6519700 },
            testnet: { BTC: 168720, LTC: 5175540, DOGE: 68215100 },
        };
        for(const coin of ['BTC', 'LTC', 'DOGE']){
            for(const [network, coins] of Object.entries(heights)){
                assert.strictEqual(registry.activeAt(key, network, coin, coins[coin] - 1, null), false);
                assert.strictEqual(registry.activeAt(key, network, coin, coins[coin], null), true);
            }
            assert.strictEqual(registry.activeAt(key, 'regtest', coin, 0, null), true);
            assert.strictEqual(registry.activeAt(key, 'regtest', coin, -1, null), false);
        }
    });

    it('keeps fully funded charges and metering intact', async function(){
        const f = await settled('5');
        assert.strictEqual(f.fee, '2');
        assert.strictEqual(f.executions[0].GAS_USED, 200000);
        assert.deepStrictEqual(f.reads, [['payer']]);
        assert.strictEqual(f.run.data.PROBE_SETTLED_GAS_FEE, '2');
        assert.deepStrictEqual(f.balances, { 7: '5' });
    });

    it('limits the fee to available funds without changing execution metering', async function(){
        const f = await settled('1');
        assert.strictEqual(f.fee, '1');
        assert.strictEqual(f.deploy.util.bcstr(f.debits[0][1]), '1');
        assert.strictEqual(f.executions[0].GAS_USED, 200000);
        assert.strictEqual(f.run.data.PROBE_SETTLED_GAS_FEE, '1');
    });

    it('reserves all same-source pending GAS debits and preserves other rows', async function(){
        const pendingDebits = [['XCHAIN', '0.5', 'payer'], ['XCHAIN', '0.25', 'payer'],
            ['OTHER', '3', 'payer'], ['XCHAIN', '4', 'other']];
        const f = await settled('2', undefined, { pendingDebits });
        assert.strictEqual(f.fee, '1.25');
        assert.strictEqual(f.run.data.PROBE_SETTLED_GAS_FEE, '2');
        assert.deepStrictEqual(f.debits.slice(0, 4), pendingDebits);
        assert.deepStrictEqual(f.balances, { 7: '2' });
    });

});

describe('DEPLOY fee settlement boundary behavior', function(){
    it('floors unavailable balances and keeps full ledger precision', async function(){
        for(const held of ['0', '-1', undefined]){
            const f = fixture();
            f.balances[7] = held;
            settle.settleGas(f.deploy, f.run);
            await settle.writeLedger(f.deploy, f.run);
            assert.strictEqual(f.deploy.util.bcstr(f.run.fee), '0');
        }
        const f = await settled('1.000000009', undefined, { pendingDebits: [['XCHAIN', '0.5', 'payer']] });
        assert.strictEqual(f.fee, '0.500000009');
    });

    it('uses the same accounting for deferred and pending deployments', async function(){
        for(const overrides of [{ skipBaseFee: true, gasLimit: 0 }, { error: 'pending', landedPending: true }]){
            const f = await settled('1', undefined, overrides);
            assert.strictEqual(f.fee, '1');
            assert.strictEqual(f.reads.length, 1);
        }
    });

    it('leaves public-network settlement and below-boundary reads unchanged', async function(){
        for(const network of ['mainnet', 'testnet']){
            const f = await settled('5', network);
            assert.strictEqual(f.fee, '2');
            assert.deepStrictEqual(f.reads, []);
        }
        const f = await settled('5', 'regtest', { data: { SOURCE: 'payer', BLOCK_INDEX: -1 } });
        assert.deepStrictEqual(f.reads, []);
    });

    it('does not read balances or debit GAS for native payment or rejected runs', async function(){
        for(const overrides of [{ feePaymentMode: 1 }, { error: 'invalid' }, { tokenInfo: null }]){
            const f = await settled('5', undefined, overrides);
            assert.deepStrictEqual(f.reads, []);
            assert.deepStrictEqual(f.debits, []);
        }
    });
});
