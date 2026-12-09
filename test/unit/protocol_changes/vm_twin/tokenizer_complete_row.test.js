'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const assert = require('assert');
const ProtocolChanges = require('../../../../src/protocol_changes.js');
const table = require('../../../../src/protocol_changes/changes_5.js');

const KEY = 'protocol_changes.changes.LINT_TOKENIZER_COMPLETE';
const TESTNET_TIME = 1796947200;

function enabledAt(name, network, time) {
    const pc = new ProtocolChanges({
        config: { NETWORK: network },
        util: {},
        decoderDb: { getBlockTime: async () => time }
    });
    return pc.isEnabled(name, 1);
}

describe('protocol_changes/LINT_TOKENIZER_COMPLETE row @regression @tier1', function () {
    it('is registered in part 5 and has the registry shape', function () {
        const changes = new ProtocolChanges({ config: {}, util: {} }).changes;
        const entry = table.find((row) => row[0] === 'LINT_TOKENIZER_COMPLETE');
        assert.ok(Object.prototype.hasOwnProperty.call(changes, 'LINT_TOKENIZER_COMPLETE'));
        assert.deepStrictEqual(changes.LINT_TOKENIZER_COMPLETE, ProtocolChanges.get(KEY));
        assert.deepStrictEqual(entry, [
            'LINT_TOKENIZER_COMPLETE', '0.2.0', 0,
            TESTNET_TIME, 0, 0, 0, 0
        ]);
    });

    it('is active from mainnet and regtest genesis and from its armed time on testnet', async function () {
        const row = ProtocolChanges.get(KEY);
        assert.strictEqual(row.mainnet_time, 0);
        assert.strictEqual(row.testnet_time, TESTNET_TIME);
        assert.strictEqual(row.regtest_time, 0);
        assert.strictEqual(await enabledAt('LINT_TOKENIZER_COMPLETE', 'testnet', TESTNET_TIME - 1), false);
        assert.strictEqual(await enabledAt('LINT_TOKENIZER_COMPLETE', 'testnet', TESTNET_TIME), true);
        assert.strictEqual(await enabledAt('LINT_TOKENIZER_COMPLETE', 'mainnet', 0), true);
        assert.strictEqual(await enabledAt('LINT_TOKENIZER_COMPLETE', 'regtest', 0), true);
        assert.strictEqual(ProtocolChanges.LINT_TOKENIZER_COMPLETE_MAINNET_TIME, 0);
        assert.strictEqual(ProtocolChanges.LINT_TOKENIZER_COMPLETE_TESTNET_TIME, row.testnet_time);
    });

    it('matches the bundled VM activation map per network', function () {
        const vm = require('xchain-vm');
        const gate = vm.LINT_TOKENIZER_COMPLETE_ACTIVATION;
        assert.notStrictEqual(gate, undefined,
            'xchain-vm did not export LINT_TOKENIZER_COMPLETE_ACTIVATION');
        const row = ProtocolChanges.get(KEY);
        assert.strictEqual(gate.mainnet, row.mainnet_time, 'VM mainnet activation');
        assert.strictEqual(gate.testnet, row.testnet_time, 'VM testnet activation');
        assert.strictEqual(gate.regtest, row.regtest_time, 'VM regtest activation');
    });
});
