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
const ProtocolChanges = require('../../../../src/protocol_changes.js');
const { UNARMED, UNPINNED } = require('../../../../src/protocol_changes/core.js');
const { touchedKeyCapActive } = require('../../../../src/consensus/gates/touched_key_cap.js');

const ACTIVATION = 'touched_key_cap_activation.TOUCHED_KEY_CAP_ACTIVATION';
const DEACTIVATION = 'touched_key_cap_deactivation.TOUCHED_KEY_CAP_DEACTIVATION';
const LIMIT = 'touched_key_cap_activation.MAX_TOUCHED_KEYS_PER_TX';
const BULK = 'malformed_send_bulk_activation.MALFORMED_SEND_BULK_ACTIVATION';
const TESTNET = {
    BTC: { activation: 166300, deactivation: 5418100 },
    LTC: { activation: UNPINNED, deactivation: UNPINNED },
    DOGE: { activation: 68166900, deactivation: 68205500 },
};
const BULK_HEIGHTS = {
    mainnet: { BTC: 981500, LTC: 3235500, DOGE: 6512500 },
    testnet: { BTC: 166300, LTC: 5162100, DOGE: 68166900 },
};

function capActive(network, coin, height){
    return touchedKeyCapActive({ NETWORK: network, COIN: coin }, height);
}

describe('touched-key cap interval @regression @tier1', function () {
    it('keeps the historical constant without activating it on mainnet', function () {
        assert.strictEqual(ProtocolChanges.get(LIMIT), 1000);
        assert.strictEqual(ProtocolChanges.registry.unitOf(LIMIT), 'constant');
        for(const coin of ['BTC', 'LTC', 'DOGE']){
            assert.strictEqual(ProtocolChanges.get(ACTIVATION)[coin + ':mainnet'], UNPINNED, coin);
            assert.strictEqual(ProtocolChanges.get(DEACTIVATION)[coin + ':mainnet'], UNPINNED, coin);
            assert.strictEqual(capActive('mainnet', coin, Number.MAX_SAFE_INTEGER), false, coin);
        }
    });

    it('preserves only the released BTC and DOGE testnet intervals', function () {
        for(const [coin, range] of Object.entries(TESTNET)){
            assert.strictEqual(ProtocolChanges.get(ACTIVATION)[coin + ':testnet'], range.activation, coin);
            assert.strictEqual(ProtocolChanges.get(DEACTIVATION)[coin + ':testnet'], range.deactivation, coin);
            if(range.activation === UNPINNED){
                assert.strictEqual(capActive('testnet', coin, Number.MAX_SAFE_INTEGER), false, coin);
                continue;
            }
            assert.strictEqual(capActive('testnet', coin, range.activation - 1), false, coin + ' below');
            assert.strictEqual(capActive('testnet', coin, range.activation), true, coin + ' at activation');
            assert.strictEqual(capActive('testnet', coin, range.deactivation - 1), true, coin + ' before end');
            assert.strictEqual(capActive('testnet', coin, range.deactivation), false, coin + ' at end');
        }
    });

    it('preserves regtest block zero and deactivates the cap from block one', function () {
        assert.strictEqual(capActive('regtest', 'BTC', 0), true);
        assert.strictEqual(capActive('regtest', 'BTC', 1), false);
    });

    it('leaves bare testnet rows unarmed', function () {
        assert.strictEqual(ProtocolChanges.get(ACTIVATION).testnet, UNARMED);
        assert.strictEqual(ProtocolChanges.get(DEACTIVATION).testnet, UNARMED);
        assert.strictEqual(capActive('testnet', null, Number.MAX_SAFE_INTEGER), false);
    });

    it('keeps malformed SEND batching on its original independent boundaries', function () {
        for(const [network, heights] of Object.entries(BULK_HEIGHTS)){
            for(const [coin, height] of Object.entries(heights)){
                assert.strictEqual(ProtocolChanges.registry.activeAt(BULK, network, coin, height - 1, null), false,
                    network + ' ' + coin + ' below');
                assert.strictEqual(ProtocolChanges.registry.activeAt(BULK, network, coin, height, null), true,
                    network + ' ' + coin + ' at');
            }
        }
    });
});
