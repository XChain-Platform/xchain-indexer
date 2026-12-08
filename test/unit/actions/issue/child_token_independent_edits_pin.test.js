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

const assert = require('node:assert/strict');
const {
    childTokenIndependentEditsActiveAt,
} = require('../../../../src/actions/issue/tick_rules.js');

describe('child token independent edits activation pin', function(){
    it('keeps every mainnet coin active from genesis', function(){
        for(const coin of ['BTC', 'LTC', 'DOGE']){
            assert.equal(childTokenIndependentEditsActiveAt('mainnet', coin, 0), true);
            assert.equal(childTokenIndependentEditsActiveAt('mainnet', coin, 9999999998), true);
        }
    });

    it('keeps each testnet coin at its exact activation height', function(){
        const boundaries = [
            ['BTC', 157235],
            ['LTC', 4930600],
            ['DOGE', 68012800],
        ];
        for(const [coin, height] of boundaries){
            assert.equal(childTokenIndependentEditsActiveAt('testnet', coin, height - 1), false);
            assert.equal(childTokenIndependentEditsActiveAt('testnet', coin, height), true);
        }
    });

    it('keeps regtest active and the bare testnet row unarmed', function(){
        assert.equal(childTokenIndependentEditsActiveAt('regtest', 'BTC', 0), true);
        for(const height of [0, 1, 9999999998]){
            assert.equal(childTokenIndependentEditsActiveAt('testnet', null, height), false);
        }
    });
});
