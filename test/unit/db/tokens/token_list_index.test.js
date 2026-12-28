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
 * The list indexes a token row stores. A padded index is stored as the list it names.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert  = require('assert');
const Utility = require('../../../../src/utility');
const writer  = require('../../../../src/db/tokens/token_writer');

// The allow_list and block_list values createToken binds for one spelling.
async function boundLists(value){
    let bound;
    let db = {
        util: new Utility(),
        config: { MIN_TOKEN_DECIMALS: 0, MAX_TOKEN_DECIMALS: 18 },
        normalizeDataValues: (data) => ({ ...data }),
        createTicker: async () => 1,
        createAddress: async () => 1,
        doQuery: async (query, args) => { if(/^INSERT/.test(query.trim())) bound = { columns: query, args }; return []; }
    };
    await writer.createToken.call(db, { TICK: 'T', DECIMALS: '0', ACTION_INDEX: 9, ALLOW_LIST: value, BLOCK_LIST: value });
    let names = bound.columns.slice(bound.columns.indexOf('(') + 1, bound.columns.indexOf(')')).split(',').map((name) => name.trim());
    return [bound.args[names.indexOf('allow_list')], bound.args[names.indexOf('block_list')]];
}

describe('token list indexes', function () {
    for(let zeros of [18, 20, 400])
        it('stores the list an index with ' + zeros + ' padding zeros names', async function () {
            for(let bound of await boundLists('25' + '0'.repeat(zeros) + 'e-' + zeros))
                assert.strictEqual(new Utility().storedIntegerOf(bound).toFixed(), '25');
        });

    it('keeps every index it already stored', async function () {
        for(let [value, stored] of [['25', 25], [25, 25], ['25.0', 25], ['250e-1', 250], ['0', 0], ['', null], [null, null], ['abc', null]])
            assert.deepStrictEqual(await boundLists(value), [stored, stored], String(value));
    });
});
