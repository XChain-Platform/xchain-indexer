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
 *
 * An ORDER or SWAP asking for a token on another chain has its GET_AMOUNT checked by the
 * hub, not here. Text longer than the row's VARCHAR(250) is refused after every other check; a value that stores is untouched.
 *
 **********************************************************************/

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert  = require('assert');
const sinon   = require('sinon');
const Utility = require('../../../../src/utility.js');
const { recordOrder } = require('../../../../src/actions/order/settle.js');
const { recordSwap }  = require('../../../../src/actions/swap/settle.js');

const REFUSED = 'invalid: GET_AMOUNT (format)';
const WRITERS = [['ORDER', recordOrder, 'createOrder', 'order'], ['SWAP', recordSwap, 'createSwap', 'swap']];
const CASES = [
    ['251 digits',                         '9'.repeat(251),           false,           REFUSED],
    ['a fraction past the column',         '0.' + '0'.repeat(299) + '1', false,        REFUSED],
    ['250 digits',                         '9'.repeat(250),           false,           'valid'],
    ['a short amount padded with spaces',  '5' + ' '.repeat(300),     false,           'valid'],
    ['digits past the finite range',       '9'.repeat(309),           false,           'valid'],
    ['text that is not a number',          'A'.repeat(300),           false,           'valid'],
    ['no amount',                          '',                        false,           'valid'],
    ['a row already refused',              '9'.repeat(251),           'invalid: EXPIRATION (past)', 'invalid: EXPIRATION (past)'],
];

describe('cross-chain ask past its column @regression @tier1', function () {
    for (const [action, record, writer, row] of WRITERS)
        for (const [name, amount, error, status] of CASES)
            it(action + ' with ' + name + ' records ' + status, async function () {
                const data = { GIVE_AMOUNT: '1', GET_AMOUNT: amount, GET_COIN: 'LTC', GET_TICK: 'T', GIVE_TICK: 'T', SOURCE: 'a' };
                const st = { format: 0, data, error, [row]: Object.assign({}, data) };
                const util = new Utility();
                sinon.stub(util, 'addAddressTicker');
                const indexerDb = { [writer]: sinon.stub().resolves() };
                await record({ util, indexerDb, config: { COIN: 'BTC', INTEGER_FIELDS: {} } }, st);
                assert.strictEqual(st.status, status);
                assert.strictEqual(indexerDb[writer].firstCall.args[0].STATUS, status);
            });
});
