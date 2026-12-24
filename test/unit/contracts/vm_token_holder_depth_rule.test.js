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
 *
 * A contract run whose caller holds a token, or whose contract has stakes, completes in the
 * real subprocess VM with the native depth rule on (regtest runs it from genesis).
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const BTC = require('../../../src/coins/BTC.js');
const { PATHS, buildVmRail } = require('../../helpers/vm_opts_rail.js');

// Below this activation a staked token named __proto__ hides every total from the worker.
const OWN_KEY_ARM = 'XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION';
const STAKE_STRINGS = ['STAKE_SNAPSHOT_DECIMAL_STRINGS', 'GUARD_STAKE_SNAPSHOT_DECIMAL_STRINGS'];

describe('contract runs for a token holder under the native depth rule @regression @tier1', function () {
    this.timeout(60000);
    let vm, results, savedArm;

    before(function () {
        savedArm = process.env[OWN_KEY_ARM];
        process.env[OWN_KEY_ARM] = '0';
        // Loud on purpose: a binding that fails to load must fail this suite, not skip it.
        const XChainVM = require('xchain-vm');
        const { isNativeDepthActive } = require('xchain-vm/src/index/height_gates/native_depth.js');
        assert.strictEqual(isNativeDepthActive('regtest', 'BTC', 100), true, 'the rule is on at the test block');
        const real = new XChainVM({ gasSchedule: BTC.GAS_SCHEDULE, gasCeiling: 1000000, execution: 'subprocess',
            limits: { maxCpuTimeMs: 30000, maxMemory: 8, maxEmissions: 50, maxStateKeys: 10000, maxStateValueSize: 65536 } });
        vm = { shutdown: () => real.shutdown(), execute: async (opts) => {
            const result = await real.execute(opts);
            results.push(result);
            return result;
        } };
    });
    after(async function () {
        if(savedArm === undefined) delete process.env[OWN_KEY_ARM]; else process.env[OWN_KEY_ARM] = savedArm;
        if(vm) await vm.shutdown();
    });
    beforeEach(function () { results = []; });
    afterEach(function () { sinon.restore(); });

    for(const name of PATHS){
        it(name + ' reads the token and the stakes and settles', async function () {
            for(const off of [[], STAKE_STRINGS]){
                results = [];
                await buildVmRail({ vm, off })[name]();
                assert.strictEqual(results.length, 1);
                assert.strictEqual(results[0].success, true, results[0].error);
                const read = JSON.parse(results[0].returnValue);
                assert.deepStrictEqual(read.tokens['t:TEST'][0].SUPPLY, { mathjs: 'BigNumber', value: '5.5' });
                assert.strictEqual(read.tokens['t:TEST'][1], '7.25');
                if(name === 'deploy') continue;
                assert.deepStrictEqual(read.stakes['t:TEST'][0],
                    off.length ? { mathjs: 'BigNumber', value: '3.5' } : '3.5');
            }
        });
    }
});
