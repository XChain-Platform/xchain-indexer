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
const { UNARMED } = require('../../../../src/protocol_changes/core.js');

const KEY = 'vote_decide_horizon_activation.VOTE_DECIDE_HORIZON_ACTIVATION';

describe('vote decide horizon gate row @regression @tier1', function () {
    it('is active from genesis on regtest and unarmed on every live chain', function () {
        const row = ProtocolChanges.get(KEY);
        assert.strictEqual(ProtocolChanges.registry.unitOf(KEY), 'height');
        assert.strictEqual(row.regtest, 0);
        for (const coin of ['BTC', 'LTC', 'DOGE']) {
            assert.strictEqual(ProtocolChanges.registry.activeAt(KEY, 'regtest', coin, 0, null), true);
            for (const network of ['mainnet', 'testnet']) {
                assert.strictEqual(row[network], UNARMED);
                assert.strictEqual(row[coin + ':' + network], UNARMED);
                assert.strictEqual(ProtocolChanges.registry.activeAt(KEY, network, coin, UNARMED - 1, null), false);
            }
        }
    });
});
