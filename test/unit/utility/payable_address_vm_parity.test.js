// @ts-nocheck
//
// Copyright (c) 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const Utility = require('../../../src/utility.js');
const {
    ADDRESS_PARAMS,
    PAYABLE_ADDRESS_VECTORS,
    isPayableAddress,
} = require('xchain-vm/src/protocol/payable_address.js');
const coins = require('../../../src/coins');

describe('SEND and VM payment-address parity', function () {
    it('binds the VM parameters to the indexer coin registry', function () {
        for (const coin of coins.ALLOWED_COINS) {
            for (const network of coins.NETWORKS) {
                const canonical = coins.getCoinConfig(coin, network).net;
                assert.deepStrictEqual(ADDRESS_PARAMS[coin][network], {
                    p2pkh: canonical.pubKeyHash,
                    p2sh: canonical.scriptHash,
                    hrp: canonical.bech32 === undefined ? null : canonical.bech32,
                }, coin + ':' + network);
            }
        }
    });

    it('uses one verdict for every shared coin and network vector', function () {
        for (const row of PAYABLE_ADDRESS_VECTORS) {
            const util = new Utility({ COIN: row.coin, NETWORK: row.network });
            for (const expected of [true, false]) {
                const addresses = Object.values(expected ? row.valid : row.invalid);
                for (const address of addresses) {
                    assert.strictEqual(util.isCryptoAddress(address), expected,
                        row.coin + ':' + row.network + ' SEND ' + address);
                    assert.strictEqual(util.isCryptoAddress(address),
                        isPayableAddress(address, row.coin, row.network),
                        row.coin + ':' + row.network + ' VM parity ' + address);
                }
            }
        }
    });
});
