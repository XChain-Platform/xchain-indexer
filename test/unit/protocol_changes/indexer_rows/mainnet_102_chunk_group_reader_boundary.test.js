// Copyright (c) 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const sinon = require('sinon');
const { HASH, carrierChunk, buildHarness, assemblerData } =
    require('../../actions/contract/deploy_deferred.test/helpers/harness.js');

const BOUNDARIES = { BTC: 981500, LTC: 3235500, DOGE: 6512500 };

async function runAt(coin, blockIndex) {
    const h = buildHarness({ chunkRows: [carrierChunk({ action_index: 10 })], ctorGas: 5000 });
    h.handler.config.NETWORK = 'mainnet';
    h.handler.config.COIN = coin;
    const data = assemblerData({ BLOCK_INDEX: blockIndex });
    await h.handler.parse(['2', HASH, '100000', 'x'], data, null);
    return {
        gasUsed: h.db.createContractExecution.firstCall.args[0].GAS_USED,
        consumptionReads: h.db.doQuery.callCount,
    };
}

describe('1.0.2 chunk-group reader boundaries @regression @tier1', function () {
    afterEach(() => sinon.restore());

    for(const [coin, boundary] of Object.entries(BOUNDARIES)) {
        it('keeps legacy behavior below the ' + coin + ' boundary', async function () {
            assert.deepStrictEqual(await runAt(coin, boundary - 1), {
                gasUsed: 105000,
                consumptionReads: 0,
            });
        });

        it('hardens chunk groups at the ' + coin + ' boundary', async function () {
            assert.deepStrictEqual(await runAt(coin, boundary), {
                gasUsed: 105580,
                consumptionReads: 1,
            });
        });
    }
});
