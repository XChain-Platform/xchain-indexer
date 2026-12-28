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
 * contract_executions.input_params is TEXT. A value the column cannot hold is stored as
 * NULL, and every value it can hold is bound exactly as given.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert    = require('assert');
const contracts = require('../../../src/db/contracts/index.js');
const Utility   = require('../../../src/utility.js');
const { getTestConfig } = require('../../fixtures/config');

const MAX = 65535;
const COLUMN = 'input_params';

// The parameter bound for input_params, on the insert and on the update path.
async function boundParams(value, exists) {
    let bound;
    const self = {
        config: getTestConfig(), util: new Utility(),
        normalizeDataValues: (d) => d, nullRefusedPrefixedFields: (d) => d,
        getAddressId: async () => 1, createStatus: async () => 1,
        doQuery: async (sql, args) => {
            if (/^\s*SELECT/.test(sql)) return exists ? [{ action_index: 7 }] : [];
            const names = exists ? [...sql.matchAll(/(\w+)=\?/g)].map((m) => m[1])
                                 : sql.slice(sql.indexOf('(') + 1, sql.indexOf(')')).split(',').map((s) => s.trim());
            assert.ok(names.includes(COLUMN), 'the write names input_params');
            bound = args[names.indexOf(COLUMN)];
            return {};
        },
    };
    await contracts.createContractExecution.call(self, {
        ACTION_INDEX: 7, CONTRACT_INDEX: 1, CALLER: 'a', METHOD_NAME: 'run', INPUT_PARAMS: value,
        GAS_USED: 1, GAS_LIMIT: 1, STATUS: 'valid', ERROR_MESSAGE: null, EMITTED_COUNT: 0, BLOCK_INDEX: 1,
    });
    return bound;
}

const KEPT = {
    'an empty value':                          '',
    'null':                                    null,
    'an ordinary value':                       'a|b|{"c":1}',
    'a value of exactly the column size':      'a'.repeat(MAX),
    'a two-byte value of the column size':     '\u00e9'.repeat((MAX - 1) / 2) + 'a',
    'a value past it only by trailing spaces': 'a'.repeat(MAX) + '   ',
};
const REFUSED = {
    'one byte past the column':                'a'.repeat(MAX + 1),
    'fewer characters but more bytes':         '\u00e9'.repeat(MAX / 2 + 1),
};

describe('contract_executions.input_params fits its column @regression @tier1', function () {
    for (const exists of [false, true]) {
        const path = exists ? 'update' : 'insert';
        for (const [name, value] of Object.entries(KEPT))
            it('keeps ' + name + ' as given on ' + path, async function () {
                assert.ok(await boundParams(value, exists) === value);
            });
        for (const [name, value] of Object.entries(REFUSED))
            it('stores NULL for ' + name + ' on ' + path, async function () {
                assert.ok(await boundParams(value, exists) === null);
            });
    }
});
