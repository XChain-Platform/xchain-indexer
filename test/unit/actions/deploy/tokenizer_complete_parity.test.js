// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const XChainVM = require('xchain-vm');
const { lintContractCode } = require('../../../../src/actions/deploy/lint.js');
const ProtocolChanges = require('../../../../src/protocol_changes.js');
const { getTestConfig } = require('../../../fixtures/config.js');

const TESTNET_TIME = 1796947200;
const UNFINISHED = 'var a, b, x;\nx = a ? {} : {} / 2;\nif(a){}else if(a){}';
const FINISHING = 'var x = (1 + 2);';
const REFUSAL = 'invalid: CODE_ENCODING (unsupported syntax (ES2020 maximum): ' +
    'Unterminated regular expression (2:17))';

let vm;

async function deployVerdict(network, time, height, code) {
    const protocolChanges = new ProtocolChanges({
        config: { NETWORK: network },
        util: {},
        decoderDb: { getBlockTime: async () => time }
    });
    const deploy = {
        config: { NETWORK: network, COIN: 'BTC' },
        actions: { vm, protocolChanges }
    };
    const run = { code, data: { BLOCK_INDEX: height }, error: null };
    await lintContractCode(deploy, run);
    return run.error;
}

describe('DEPLOY tokenizer-complete network parity @regression @tier1', function () {
    before(function () {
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

    it('refuses an unfinished-tokenizer source on mainnet at any height', async function () {
        for (const height of [0, 10000000])
            assert.strictEqual(await deployVerdict('mainnet', 0, height, UNFINISHED), REFUSAL);
    });

    it('accepts an unfinished-tokenizer source on testnet before its activation time', async function () {
        assert.strictEqual(await deployVerdict('testnet', TESTNET_TIME - 1, 10000000, UNFINISHED), null);
    });

    it('refuses an unfinished-tokenizer source on testnet from its activation time', async function () {
        assert.strictEqual(await deployVerdict('testnet', TESTNET_TIME, 10000000, UNFINISHED), REFUSAL);
    });

    it('accepts a finishing source on both networks when each gate is active', async function () {
        assert.strictEqual(await deployVerdict('mainnet', 0, 0, FINISHING), null);
        assert.strictEqual(await deployVerdict('testnet', TESTNET_TIME, 0, FINISHING), null);
    });
});
