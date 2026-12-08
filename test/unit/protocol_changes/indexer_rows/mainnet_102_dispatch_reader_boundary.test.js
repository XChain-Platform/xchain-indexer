// Copyright (c) 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const dispatchQuorum = require('../../../../src/actions/xexec/dispatch_quorum.js');

async function resolvedSnapshot(snapshotBlock) {
    const reads = [];
    const indexerDb = {
        getStakeWeightsByCapability: async (capability, height) => {
            reads.push(height);
            return [];
        },
        getValidatorsByCapability: async (capability, height) => {
            reads.push(height);
            return [];
        },
        getActiveCapabilityCount: async () => 0,
    };
    await dispatchQuorum.verifyDispatchQuorum.call({
        config: { NETWORK: 'mainnet', COIN: 'BTC' },
        indexerDb,
    }, { snapshot_block: snapshotBlock, network: 'mainnet' });
    assert.strictEqual(reads.length, 1);
    return reads[0];
}

describe('1.0.2 dispatch reader boundary @regression @tier1', function () {
    it('keeps the declared BTC snapshot below 981500', async function () {
        assert.strictEqual(await resolvedSnapshot(981499), 981499);
    });

    it('buries the declared BTC snapshot at 981500', async function () {
        assert.strictEqual(await resolvedSnapshot(981500), 981494);
    });
});
