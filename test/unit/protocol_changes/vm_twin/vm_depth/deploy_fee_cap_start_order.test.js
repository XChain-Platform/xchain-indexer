// @ts-nocheck
//
// Copyright (c) 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const core = require('../../../../../src/protocol_changes/core.js');
const registry = require('../../../../../src/protocol_changes.js');
const { assertStartOrder } = require('../../../../../src/protocol/gate_start_order.js');

const ENTRY = require.resolve('../../../../../src/protocol_changes.js');
const METER = 'vm_allocation_meter_activation.VM_ALLOCATION_METER_ACTIVATION';
const CAP = 'deploy_fee_cap_activation.DEPLOY_FEE_CAP_ACTIVATION';
const { UNARMED, UNPINNED } = core;

function tables(meter, cap) {
    const built = core.createRegistry();
    built.addGate(METER, 'height', meter);
    built.addGate(CAP, 'height', cap);
    return built;
}

// Loads the gate table afresh with some entries of the two rows changed.
function loadWith(changes) {
    const { createRegistry } = core, loaded = require.cache[ENTRY];
    core.createRegistry = function () {
        const built = createRegistry(), add = built.addGate;
        built.addGate = (key, unit, table) => add.call(built, key, unit, changes[key] ? { ...table, ...changes[key] } : table);
        return built;
    };
    delete require.cache[ENTRY];
    try { return require(ENTRY); } finally { core.createRegistry = createRegistry; require.cache[ENTRY] = loaded; }
}

describe('protocol changes deploy fee cap and allocation meter start order', function () {
    it('holds on the present table, with both rules on from genesis on regtest', function () {
        assertStartOrder(registry.registry);
        for (const key of [METER, CAP]) assert.strictEqual(registry.get(key).regtest, 0, key);
        assert.deepStrictEqual(loadWith({}).rows(), registry.rows());
    });

    it('refuses to load a table where the cap starts after the meter on any network', function () {
        for (const chain of ['mainnet', 'testnet', 'BTC:mainnet', 'LTC:mainnet', 'DOGE:testnet'])
            assert.throws(() => loadWith({ [METER]: { [chain]: 1000 } }), new RegExp('deploy fee cap .* ' + chain + ' '), chain);
        assert.throws(() => loadWith({ [CAP]: { regtest: 1 } }), /deploy fee cap .* regtest /);
        assert.throws(() => loadWith({ [METER]: { 'BTC:testnet': 1000 }, [CAP]: { 'BTC:testnet': 1001 } }), /BTC:testnet has heights 1001 and 1000/);
        assert.throws(() => loadWith({ [METER]: { 'BTC:testnet': 1000 }, [CAP]: { 'BTC:testnet': UNPINNED } }), /BTC:testnet /);
    });

    it('loads a table where the cap starts with the meter, before it, or alone', function () {
        for (const height of [1000, 999, 0])
            loadWith({ [METER]: { 'BTC:testnet': 1000 }, [CAP]: { 'BTC:testnet': height } });
        loadWith({ [CAP]: { mainnet: 5 } });
    });

    it('reads the entry of a coin before the entry of its network, in either row', function () {
        assert.throws(() => assertStartOrder(tables({ testnet: 100 }, { testnet: 0, 'BTC:testnet': 101 })), /BTC:testnet /);
        assertStartOrder(tables({ testnet: 100, 'BTC:testnet': 500 }, { testnet: 100, 'BTC:testnet': 500 }));
        assertStartOrder(tables({ testnet: UNARMED, mainnet: UNPINNED }, { testnet: UNPINNED, mainnet: UNARMED }));
    });
});
