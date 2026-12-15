/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 ********************************************************************/

'use strict';

const assert = require('node:assert');
const {
    FIXTURE_DEFAULT_BLOCK_TIME,
    resolveGenesisBlockTime,
} = require('../lib/genesis_block_time.js');

describe('bin/lib/genesis_block_time', function () {
    it('uses a supplied positive integer block time', function () {
        assert.strictEqual(resolveGenesisBlockTime('mainnet', '1798765432'), 1798765432);
    });

    it('refuses a missing mainnet block time', function () {
        assert.throws(
            () => resolveGenesisBlockTime('mainnet', undefined),
            /XCHAIN_GENESIS_BLOCK_TIME is required for mainnet/
        );
    });

    for (const value of ['1.5', '0', '-1']) {
        it('refuses the non-positive-integer value ' + value, function () {
            assert.throws(
                () => resolveGenesisBlockTime('regtest', value),
                /XCHAIN_GENESIS_BLOCK_TIME must be a positive integer/
            );
        });
    }

    it('keeps the fixture default when the value is missing outside mainnet', function () {
        assert.strictEqual(
            resolveGenesisBlockTime('regtest', undefined),
            FIXTURE_DEFAULT_BLOCK_TIME
        );
    });
});
