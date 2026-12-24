'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const ProtocolChanges = require('../../../src/protocol_changes.js');

const BOUND_KEY = 'price_landed_median_bound_activation.PRICE_LANDED_MEDIAN_BOUND_ACTIVATION';
const ADMISSION_KEY = 'price_batch_admission_activation.PRICE_BATCH_ADMISSION_ACTIVATION';
const COINS = ['BTC', 'LTC', 'DOGE'];
const HEIGHTS = {
    mainnet: { BTC: 982200, LTC: 3238700, DOGE: 6519700 },
    testnet: { BTC: 168720, LTC: 5175540, DOGE: 68215100 },
};

function active(key, network, coin, height) {
    return ProtocolChanges.registry.activeAt(key, network, coin, height, null);
}

describe('PRICE landed median bound committed row @regression @tier1', function () {
    it('keeps the bound off on public networks and on from regtest genesis', function () {
        assert.deepStrictEqual(ProtocolChanges.get(BOUND_KEY), {
            mainnet: ProtocolChanges.UNARMED,
            testnet: ProtocolChanges.UNARMED,
            regtest: 0,
        });
        for(const network of ['mainnet', 'testnet']) {
            for(const coin of COINS) {
                assert.strictEqual(active(BOUND_KEY, network, coin, HEIGHTS[network][coin]), false,
                    network + ' ' + coin);
            }
        }
        for(const coin of COINS.concat([null])) {
            assert.strictEqual(active(BOUND_KEY, 'regtest', coin, 0), true, String(coin));
        }
    });

    it('keeps PRICE batch admission armed at every v1.0.13 boundary', function () {
        const row = ProtocolChanges.get(ADMISSION_KEY);
        assert.deepStrictEqual(row, {
            mainnet: ProtocolChanges.UNARMED,
            'BTC:mainnet': HEIGHTS.mainnet.BTC,
            'LTC:mainnet': HEIGHTS.mainnet.LTC,
            'DOGE:mainnet': HEIGHTS.mainnet.DOGE,
            testnet: ProtocolChanges.UNARMED,
            'BTC:testnet': HEIGHTS.testnet.BTC,
            'LTC:testnet': HEIGHTS.testnet.LTC,
            'DOGE:testnet': HEIGHTS.testnet.DOGE,
            regtest: 0,
        });
        for(const network of ['mainnet', 'testnet']) {
            for(const coin of COINS) {
                const height = HEIGHTS[network][coin];
                assert.strictEqual(active(ADMISSION_KEY, network, coin, height - 1), false,
                    network + ' ' + coin + ' below');
                assert.strictEqual(active(ADMISSION_KEY, network, coin, height), true,
                    network + ' ' + coin + ' at');
            }
        }
    });
});
