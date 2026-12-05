'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const Utility = require('../../../src/utility');
const scale = require('../../perf/setup/contract-state-scale');

describe('contract state scale benchmark harness @regression @tier1', function () {
    it('measures query, aggregation, and serialization with a mock query', async function () {
        const rows = Array.from({ length: 32 }, (_, i) => ({
            pubkey: i.toString(16).padStart(64, '0'), tick: 'BENCH', amount: '1'
        }));
        const query = async () => rows;
        const queried = await scale.timedQuery(query, 'SELECT benchmark rows');
        const measured = scale.measureStakeRows(new Utility(), queried.rows);

        assert.strictEqual(queried.rows.length, 32);
        assert.ok(queried.queryMs >= 0);
        assert.ok(measured.aggregationMs >= 0);
        assert.ok(measured.serializationMs >= 0);
        assert.ok(measured.jsonMs >= 0);
        assert.ok(measured.jsonBytes > 0);
    });

    it('groups delegation rows and serializes the grouped result', function () {
        const rows = [
            { delegation_action_index: 7, action_index: 1 },
            { delegation_action_index: 7, action_index: 2 },
            { delegation_action_index: 8, action_index: 3 }
        ];
        const measured = scale.measureDelegationRows(rows);
        assert.strictEqual(measured.groups, 2);
        assert.ok(measured.aggregationMs >= 0);
        assert.ok(measured.serializationMs >= 0);
        assert.ok(measured.jsonBytes > 0);
    });

    it('makes MariaDB EXPLAIN rows safe for JSON reports', function () {
        const explain = scale.jsonSafe([{ rows: 1000n, table: 'contract_delegations' }]);
        assert.deepStrictEqual(explain, [{ rows: '1000', table: 'contract_delegations' }]);
        assert.doesNotThrow(() => JSON.stringify(explain));
    });

    it('serializes MariaDB BigInt delegation rows and scenario results', function () {
        const rows = [{ delegation_action_index: 7n, action_index: 1000n, source_id: 9n }];
        const measured = scale.measureDelegationRows(rows);
        const result = scale.stringifyJsonSafe({ rows: 1000n, delegationDistinctSlots: measured });

        assert.strictEqual(measured.groups, 1);
        assert.ok(measured.jsonBytes > 0);
        assert.deepStrictEqual(JSON.parse(result), {
            rows: '1000',
            delegationDistinctSlots: measured,
        });
    });
});
