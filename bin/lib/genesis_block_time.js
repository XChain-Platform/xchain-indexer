/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 ********************************************************************/

'use strict';

const FIXTURE_DEFAULT_BLOCK_TIME = 1700000000;

function resolveGenesisBlockTime(network, rawValue) {
    const missing = rawValue === undefined || rawValue === '';
    if (missing) {
        if (network === 'mainnet') {
            throw new Error('XCHAIN_GENESIS_BLOCK_TIME is required for mainnet and must be a positive integer in unix seconds');
        }
        return FIXTURE_DEFAULT_BLOCK_TIME;
    }

    const text = String(rawValue);
    const value = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value <= 0) {
        throw new Error('XCHAIN_GENESIS_BLOCK_TIME must be a positive integer in unix seconds');
    }
    return value;
}

module.exports = { FIXTURE_DEFAULT_BLOCK_TIME, resolveGenesisBlockTime };
