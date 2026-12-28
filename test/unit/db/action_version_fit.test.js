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
 **********************************************************************
 *
 * actions.action_format is an unsigned byte. A version it cannot hold is stored as NULL,
 * and every version it can hold is bound exactly as given, in the lookup and the insert.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert  = require('assert');
const actions = require('../../../src/db/actions/action_index.js');
const Utility = require('../../../src/utility.js');

const util = new Utility();

async function stored(format) {
    let bound, asked;
    const data = { ACTION: 'SEND', BLOCK_INDEX: 1, TX_INDEX: 1, FORMAT: format, SOURCE: 'a' };
    await actions.createActionIndex.call({
        util, getActionIndex: async (d) => { asked = d['FORMAT']; return null; }, getNextActionIndex: async () => 1,
        createAction: async () => 1, createAddress: async () => 1,
        doQuery: async (sql, args) => { bound = args[5]; return {}; },
    }, data);
    assert.deepStrictEqual(asked, bound, 'the lookup asks for the version the insert stores');
    return { bound, seen: data['FORMAT'] };
}

describe('actions.action_format fits its column @regression @tier1', function () {
    for (const format of [0, 1, 4, 255, '2'])
        it('keeps version ' + JSON.stringify(format), async function () {
            assert.deepStrictEqual(await stored(format), { bound: format, seen: format });
        });
    for (const [name, format] of [['an unreadable', null], ['a missing', undefined], ['a negative', -1],
        ['a wide', 256], ['an infinite', Infinity], ['a not-a-number', NaN]])
        it('stores NULL for ' + name + ' version and hands the handler none', async function () {
            assert.deepStrictEqual(await stored(format), { bound: null, seen: null });
        });

    // The version reader judges the number a text names and returns the digits it starts with.
    for (const text of ['1000e-1', '2560e-1', '1' + '0'.repeat(400) + 'e-400', '.0'])
        it('stores NULL for the version read from ' + text.slice(0, 12), async function () {
            assert.deepStrictEqual(await stored(util.getFormatVersion(text)), { bound: null, seen: null });
        });
});
