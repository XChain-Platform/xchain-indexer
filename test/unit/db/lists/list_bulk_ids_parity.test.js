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

const assert = require('assert');
const bulkIds = require('../../../../src/db/lists/bulk_ids.js');

describe('LIST bulk address id parity', function () {
    it('resolves a repeated reference only after its address is created', async function () {
        let created = false;
        const db = {
            transactionConnection: {},
            _internCache: null,
            blockIndex: 101,
            util: { isNull: (value) => value === null || value === undefined || value === '' },
            probeRecoveryPending: async () => false,
            getNextAddressId: async () => 3,
            doQuery: async (query, args) => {
                if(query.startsWith('SELECT MIN(n)')) return [{ n: 0 }];
                if(query.startsWith('INSERT IGNORE INTO index_addresses')){
                    created = true;
                    return [];
                }
                if(query.includes('SELECT address FROM index_addresses WHERE id='))
                    return args.map((_, n) => ({ n, v: null }));
                if(query.includes('SELECT id FROM index_addresses WHERE id='))
                    return args.map((id, n) => ({ n, v: created && id === '3' ? 3 : null }));
                if(query.includes('SELECT id FROM index_addresses WHERE `address`='))
                    return args.map((address, n) => ({ n, v: created && address === 'new' ? 3 : null }));
                throw new Error('unexpected query: ' + query);
            },
        };

        const ids = await bulkIds.createAddressIds(db, ['^3', 'new', '^3']);

        assert.deepStrictEqual([...ids], [['^3', 3], ['new', 3]]);
    });
});
