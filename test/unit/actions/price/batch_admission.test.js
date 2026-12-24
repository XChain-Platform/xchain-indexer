// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

/*
 * PRICE batch hub push admission: the activation row is read with each coin and its block
 * index, so each coin can arm at a different height.
 */

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const gateRegistry = require('../../../../src/consensus/gate_registry');
const { handsBatchToHub, BATCH_ADMISSION_KEY } = require('../../../../src/actions/price/batch_admission.js');

const COINS = ['BTC', 'LTC', 'DOGE'];
// One height per coin, the shape a release arms the row with.
const ARMED = { BTC: 1000, LTC: 4000, DOGE: 7000 };

function armPerChain() {
    const real = gateRegistry.activeAt;
    return sinon.stub(gateRegistry, 'activeAt').callsFake((key, network, coin, height, time) =>
        (key === BATCH_ADMISSION_KEY
            ? network === 'mainnet' && Number(height) >= ARMED[coin]
            : real(key, network, coin, height, time)));
}

describe('price batch admission: read per coin at its block index @regression @tier1', function () {

    afterEach(function () {
        sinon.restore();
    });

    it('asks the row with the pushing coin and its block index', function () {
        const stub = armPerChain();
        handsBatchToHub('mainnet', 'LTC', 4321);
        assert.ok(stub.calledWith(BATCH_ADMISSION_KEY, 'mainnet', 'LTC', 4321));
    });

    it('pushes from every coin below its height and only from DOGE at it', function () {
        armPerChain();
        for (const coin of COINS) {
            assert.strictEqual(handsBatchToHub('mainnet', coin, ARMED[coin] - 1), true, coin + ' below its height');
            assert.strictEqual(handsBatchToHub('mainnet', coin, ARMED[coin]), coin === 'DOGE', coin + ' at its height');
        }
    });

    it('as committed, public chains switch at the v1.0.13 heights and regtest admits only DOGE', function () {
        const heights = {
            mainnet: { BTC: 982200, LTC: 3238700, DOGE: 6519700 },
            testnet: { BTC: 168720, LTC: 5175540, DOGE: 68215100 },
        };
        for (const [network, coins] of Object.entries(heights)) {
            for (const coin of COINS) {
                assert.strictEqual(handsBatchToHub(network, coin, coins[coin] - 1), true,
                    network + ' ' + coin + ' below');
                assert.strictEqual(handsBatchToHub(network, coin, coins[coin]), coin === 'DOGE',
                    network + ' ' + coin + ' at');
            }
        }
        assert.deepStrictEqual(COINS.map(coin => handsBatchToHub('regtest', coin, 0)), [false, false, true]);
    });
});
