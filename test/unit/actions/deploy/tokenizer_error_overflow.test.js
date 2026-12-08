// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

// A hostile DEPLOY opens with a V8-only token, which ends the depth scans early, then nests
// deep enough to overflow the V8 compile. It must be refused, never halt the block (XC-6654).

const assert = require('assert');

const { lintContractCode } = require('../../../../src/actions/deploy/lint');
const { rethrowIfInfraFault } = require('../../../../src/consensus/fault_guard.js');
const { getTestConfig } = require('../../../fixtures/config');

const CODE = 'var x = 1_000;\nvar y = ' + '('.repeat(30000) + '1' + ')'.repeat(30000) + ';';
const REFUSAL = 'invalid: CODE_ENCODING (unsupported syntax (ES2020 maximum): ' +
    'Identifier directly after number (1:9))';

// Heights where the syntax-depth gate is armed (protocol_changes/gates_flag_times.js).
const ARMED_AT = [
    { NETWORK: 'mainnet', COIN: 'BTC', HEIGHT: 0 },
    { NETWORK: 'testnet', COIN: 'BTC', HEIGHT: 156908 },
];

let XChainVM = null;
try { XChainVM = require('xchain-vm'); } catch (e) { XChainVM = null; }

let vm = null;

// Run the deploy lint and pass any throw through the block loop's own infra-fault guard.
async function deployOutcome(at) {
    const deploy = {
        config: { NETWORK: at.NETWORK, COIN: at.COIN },
        actions: { vm, protocolChanges: { isEnabled: async () => true } },
    };
    const run = { code: CODE, data: { BLOCK_INDEX: at.HEIGHT }, error: null };
    try {
        await lintContractCode(deploy, run);
    } catch (e) {
        try { rethrowIfInfraFault(e); } catch (halt) { return { halted: halt, error: run.error }; }
        throw e;
    }
    return { halted: null, error: run.error };
}

describe('DEPLOY of a V8-only source that overflows the compile', function () {
    this.timeout(60000);

    before(function () {
        if (!XChainVM) {
            if (process.env.XCHAIN_REQUIRE_SIBLINGS === '1') throw new Error('xchain-vm is not loadable');
            return this.skip();
        }
        vm = new XChainVM({
            execution: 'subprocess',
            gasSchedule: getTestConfig()['GAS_SCHEDULE'],
            gasCeiling: 1000000,
            limits: {
                maxCpuTimeMs: 30000, maxMemory: 8, maxEmissions: 50,
                maxStateKeys: 10000, maxStateValueSize: 65536, maxCodeSize: 65536
            }
        });
    });

    after(async function () {
        if (vm) await vm.shutdown();
    });

    for (const at of ARMED_AT) {
        it('is refused without halting the block loop on ' + at.COIN + ':' + at.NETWORK, async function () {
            const outcome = await deployOutcome(at);
            assert.strictEqual(outcome.halted, null,
                'the deploy lint threw a block-halting fault: ' + (outcome.halted && outcome.halted.message));
            assert.strictEqual(outcome.error, REFUSAL);
        });
    }
});
