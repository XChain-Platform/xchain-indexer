/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const Utility = require('../../../src/utility.js');
const amountRepresentability = require('../../../src/utility/validation/amount_representability_gate.js');
const orderValidate = require('../../../src/actions/order/validate.js');
const swapValidate = require('../../../src/actions/swap/validate.js');

const util = new Utility();
const BAD = '1.+5';
const token = { TICK: 'T', TICK_ID: 1, DECIMALS: 8, LOCK_MINT: 0 };

describe('unparsable legacy amount guards @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('premise: legacy validation accepts the text but raw ledger arithmetic throws', function () {
        sinon.stub(amountRepresentability, 'isAmountRepresentabilityActive').returns(false);
        assert.strictEqual(util.isValidAmountFormat(8, BAD, 1), true);
        assert.strictEqual(util.bcparses(BAD), false);
        assert.throws(() => util.debitBalances({ 1: '0' }, 1, BAD));
    });

    for(const [name, validator] of [['ORDER', orderValidate], ['SWAP', swapValidate]]){
        it(name + ' refuses GIVE_AMOUNT before reserving escrow', function () {
            const st = { format: 0, data: { GIVE_AMOUNT: BAD }, isNativeCoinGive: false,
                isOwnershipGive: false, giveTokenInfo: token, error: null, balances: { 1: '0' } };
            validator.reserveGiveAmount({ util }, st);
            assert.strictEqual(st.error, 'invalid: GIVE_AMOUNT (format)');
        });
    }
});
