// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const createHubSelector = require('../../../../src/hub/hub_db_sync/hub_selector.js');

// Ports on the validator hosts that answer for a hub that is not a validator.
const NON_VALIDATOR_PORTS = ['10000', '10001'];

describe('hub selector mainnet default seeds', function () {
    it('names each validator on its own published port, never a non-validator hub', function () {
        let seeds = createHubSelector('mainnet', { hubSeedUrls: 'default', randomInt: (max) => max - 1 })
            .status().candidates;

        assert.strictEqual(seeds.length, 5);
        let numbers = seeds.map((seed) => {
            let url = new URL(seed);
            assert.ok(!NON_VALIDATOR_PORTS.includes(url.port), seed + ' names a non-validator hub port');
            let match = /^validator0([1-5])\.xchain\.io$/.exec(url.hostname);
            assert.ok(match, seed + ' is not a validator host');
            assert.strictEqual(url.port, String(10020 + Number(match[1])), seed + ' is not its validator\'s port');
            return Number(match[1]);
        });
        assert.deepStrictEqual(numbers.slice().sort(), [1, 2, 3, 4, 5]);
    });

    it('keeps every testnet seed on the shared testnet port', function () {
        let seeds = createHubSelector('testnet', { hubSeedUrls: 'default', randomInt: (max) => max - 1 })
            .status().candidates;

        assert.strictEqual(seeds.length, 5);
        for(let seed of seeds) assert.strictEqual(new URL(seed).port, '10002', seed);
    });
});
