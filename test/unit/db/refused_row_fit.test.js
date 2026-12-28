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
 * A refused row binds a target contract index its column holds, and a refused deposit or
 * withdrawal names no tick the block Merkle leaves cannot encode. Every other row is unchanged.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert  = require('assert');
const stakes  = require('../../../src/db/contracts/stakes.js');
const deposits = require('../../../src/db/deposits');
const withdrawals = require('../../../src/db/withdrawals');
const Utility = require('../../../src/utility.js');

// Run one writer over a recording database and return the INSERT's column values by name.
async function written(method, data, { name = 'PLAIN', network = 'regtest', coin = 'BTC' } = {}) {
    let row;
    await method.call({
        util: new Utility(), config: { NETWORK: network, COIN: coin },
        normalizeDataValues: (d) => Object.assign({}, d), nullRefusedPrefixedFields: (d) => d,
        createStatus: async () => 1, getAddressId: async () => 2, getOrCreatePubkeyId: async () => 3,
        createTicker: async (tick) => (tick === null ? null : 4), getTicker: async () => name,
        doQuery: async (sql, args) => {
            const cols = /INSERT INTO \w+\s*\(([^)]*)\)/.exec(sql);
            if (cols) row = Object.fromEntries(cols[1].split(',').map((c, i) => [c.trim(), args[i]]));
            return [];
        },
    }, data);
    return row;
}

describe('a contract stake row stores a target index its column holds @regression @tier1', function () {
    const U64_MAX = '18446744073709551615';
    for (const [writer, method] of Object.entries({ stake: stakes.createContractStake,
        unstake: stakes.createContractUnstake, delegation: stakes.createContractDelegation })) {
        for (const [value, bound] of [['7', 7], ['1.5', 1.5], [null, 0], [undefined, NaN],
            ['18446744073709550000', 18446744073709550000], ['18446744073709550591', 18446744073709549568],
            ['18446744073709550592', 0], [U64_MAX, 0]])
            it(writer + ' binds ' + JSON.stringify(value) + ' as ' + bound, async function () {
                const row = await written(method, { STATUS: 'invalid: x', SIGNING_PUBKEY: 'k', TICK: 'PLAIN',
                    AMOUNT: '1', ACTION_INDEX: 9, TARGET_CONTRACT_INDEX: value });
                assert.ok(Object.is(row.target_contract_index, bound), String(row.target_contract_index));
            });
    }
});

describe('a refused deposit or withdrawal row names a tick the block leaves can encode @regression @tier1', function () {
    const data = (over) => Object.assign({ STATUS: 'invalid: TICK (unknown)', TICK: 'A', AMOUNT: '1', ACTION_INDEX: 9,
        BLOCK_INDEX: 5, CONTRACT_ACTION_INDEX: '1' }, over);
    for (const [writer, method] of [['deposit', deposits.createDeposit], ['withdrawal', withdrawals.createWithdrawal]]) {
        it(writer + ' stores NULL for a name the leaves cannot join', async function () {
            assert.strictEqual((await written(method, data(), { name: 'A\u0000B' })).tick_id, null);
        });
        it(writer + ' keeps every other name, a missing tick and a valid row', async function () {
            assert.strictEqual((await written(method, data())).tick_id, 4);
            assert.strictEqual((await written(method, data({ TICK: null }))).tick_id, null);
            assert.strictEqual((await written(method, data({ STATUS: 'valid' }))).tick_id, 4);
        });
        it(writer + ' keeps the id below the height the leaves start at', async function () {
            const at = { name: 'A\u0000B', network: 'mainnet', coin: 'BTC' };
            assert.strictEqual((await written(method, data({ BLOCK_INDEX: 958499 }), at)).tick_id, 4);
            assert.strictEqual((await written(method, data({ BLOCK_INDEX: 958500 }), at)).tick_id, null);
        });
    }
});
