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
 ********************************************************************/

'use strict';

const assert = require('assert');
const sinon = require('sinon');

const gateRegistry = require('../../../src/consensus/gate_registry.js');
const policy = require('../../../src/db/prices/oracle_preload_causality_gate.js');
const { buildOracleAPI } = require('xchain-vm/src/gateway/accessors.js');
const { ORACLE_PATHS, buildVmRail, recordingVm } = require('../../helpers/vm_opts_rail.js');

const CONTRACT_ORACLE_POLICY_GATE =
    'oracle_preload_causality_activation.CONTRACT_ORACLE_CHAIN_POLICY_ACTIVATION';

const HEIGHTS = {
    mainnet: { BTC: 982272, LTC: 3238988, DOGE: 6520420 },
    testnet: { BTC: 169121, LTC: 5206175, DOGE: 68219171 },
    regtest: { BTC: 0, LTC: 0, DOGE: 0 },
};

function priceReads(db){
    return db.doQuery.getCalls().filter(call => /\bprice_snapshots\b/.test(String(call.args[0])));
}

function readOracle(oracleData){
    let gas = 0;
    const api = buildOracleAPI({ charge: n => { gas += n; } }, { oracleData }, { VM_ORACLE_READ: 100 });
    return {
        values: [api.oracle.getPrice('BTC/USD'), api.oracle.getPriceAtRound('BTC/USD', 7),
            api.oracle.getSnapshotAge()],
        gas,
    };
}

describe('contract oracle chain policy @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('uses one refusal table on all coins, networks, heights and eight VM entry paths', async function () {
        this.timeout(120000);
        const row = gateRegistry.get(CONTRACT_ORACLE_POLICY_GATE);
        for(const [network, coins] of Object.entries(HEIGHTS)){
            for(const [coin, height] of Object.entries(coins)){
                if(network !== 'regtest')
                    assert.strictEqual(row[coin + ':' + network], height, coin + ' ' + network + ' height');
                for(const offset of [-1, 0, 1]){
                    const blockIndex = height + offset;
                    const expected = offset >= 0;
                    assert.strictEqual(policy.isContractOracleRefused(blockIndex, network, coin), expected,
                        network + ' ' + coin + ' ' + blockIndex + ' policy');
                    for(const entry of ORACLE_PATHS){
                        const vm = recordingVm();
                        const rail = buildVmRail({ vm, network, coin, blockIndex });
                        await rail[entry]();
                        assert.strictEqual(vm.seen.length, 1, entry + ' ran once');
                        const label = network + ' ' + coin + ' ' + blockIndex + ' ' + entry;
                        if(offset < 0){
                            assert.ok(vm.seen[0].oracleData, label + ' keeps the legacy oracle');
                            assert.ok(priceReads(rail.db).length > 0, label + ' keeps legacy price reads');
                        } else {
                            assert.strictEqual(vm.seen[0].oracleData, null, label + ' refuses the oracle');
                            assert.strictEqual(priceReads(rail.db).length, 0, label + ' reads no price row');
                        }
                        sinon.restore();
                    }
                }
            }
        }
    });

    it('gives an exact-quote BATCH contract call no oracle price at the release height', async function () {
        const vm = recordingVm();
        const rail = buildVmRail({ vm, network: 'mainnet', coin: 'DOGE',
            blockIndex: HEIGHTS.mainnet.DOGE });
        await rail.batchExactQuote();
        assert.strictEqual(vm.seen.length, 1, 'the exact-quote exception dispatched EXECUTE once');
        assert.strictEqual(vm.seen[0].oracleData, null);
        assert.strictEqual(priceReads(rail.db).length, 0, 'the BATCH quote read no price row');
    });

    it('keeps null, null, maximum age and the existing gas schedule', function () {
        const available = readOracle({
            getPrice: () => ({ price: '1' }),
            getPriceAtRound: () => ({ price: '1' }),
            getSnapshotAge: () => 1,
        });
        const refused = readOracle(null);
        assert.deepStrictEqual(refused.values, [null, null, Number.MAX_SAFE_INTEGER]);
        assert.strictEqual(refused.gas, 200);
        assert.strictEqual(refused.gas, available.gas, 'refusal does not change oracle read gas');
    });
});
