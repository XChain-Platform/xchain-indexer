/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************/

'use strict';

const assert = require('assert');

const stringifyQueryPlan = require('../../../helpers/query_plan/stringify.js');
const {
    CHECKPOINT_SECTION_VERSIONS_SQL,
    LATEST_ANCHOR_SQL,
    validateLatestAnchorParams,
    buildLatestAnchorResponse
} = require('../../../../src/actions/anchor/anchor_action_query.js');

describe('anchor-action-query: getlatestanchor', function () {
    it('requires a bounded string network', function () {
        for (const network of [undefined, null, '', 4, {}, [], 'x'.repeat(21)]) {
            let result = validateLatestAnchorParams({ network });
            assert.strictEqual(result.ok, false, JSON.stringify(network));
            assert.strictEqual(result.error, 'network is a required string');
        }
        assert.deepStrictEqual(validateLatestAnchorParams({ network: 'regtest' }),
            { ok: true, network: 'regtest' });
    });

    it('marks a supplementary network as absent without an unsafe utf8mb3 bind', function () {
        assert.deepStrictEqual(validateLatestAnchorParams({ network: 'reg😀' }),
            { ok: true, network: 'reg😀', unmatchable: true });
    });

    it('maps a database row to the exact dashboard response', function () {
        let row = {
            tx_hash: 'AB'.repeat(32), block_index_doge: '900', block_time: '1700000000',
            status: 'unverified'
        };
        assert.deepStrictEqual(buildLatestAnchorResponse('testnet', [row]), {
            exists: true,
            network: 'testnet',
            tx_hash: 'ab'.repeat(32),
            block_index_doge: 900,
            block_time: 1700000000,
            status: 'unverified'
        });
    });

    it('keeps database BigInts out of the JSON-RPC response', function () {
        let response = buildLatestAnchorResponse('testnet', [{
            tx_hash: 'AB'.repeat(32), block_index_doge: 900n, block_time: 1700000000n,
            status: 'valid'
        }]);
        assert.doesNotThrow(() => JSON.stringify(response));
        assert.strictEqual(response.block_index_doge, 900);
        assert.strictEqual(response.block_time, 1700000000);
    });

    it('serializes BigInt EXPLAIN estimates in assertion diagnostics', function () {
        const plan = [{ id: 1n, table: 'a', key: 'idx_anchor_block_doge', rows: 1n }];
        assert.strictEqual(stringifyQueryPlan(plan),
            '[{"id":"1","table":"a","key":"idx_anchor_block_doge","rows":"1"}]');
    });

    it('returns the exact absent response when no anchor exists', function () {
        assert.deepStrictEqual(buildLatestAnchorResponse('testnet', []),
            { exists: false, network: 'testnet' });
        assert.deepStrictEqual(buildLatestAnchorResponse('testnet', null),
            { exists: false, network: 'testnet' });
    });

    it('never lets an invalid row become the latest usable anchor', function () {
        let invalid = {
            tx_hash: '11'.repeat(32), block_index_doge: 999, block_time: 1700000999,
            status: 'invalid: signatures'
        };
        let valid = {
            tx_hash: '22'.repeat(32), block_index_doge: 900, block_time: 1700000000,
            status: 'valid'
        };
        assert.deepStrictEqual(buildLatestAnchorResponse('testnet', [invalid]),
            { exists: false, network: 'testnet' });
        assert.strictEqual(buildLatestAnchorResponse('testnet', [invalid, valid]).tx_hash,
            valid.tx_hash);
    });

    it('uses the landing-height index and joins every response field in one statement', function () {
        assert.match(LATEST_ANCHOR_SQL,
            /FROM anchor_actions a FORCE INDEX \(idx_anchor_block_doge\)/);
        assert.match(LATEST_ANCHOR_SQL, /JOIN index_statuses s FORCE INDEX \(PRIMARY\) ON s\.id = a\.status_id/);
        for (const join of ['index_statuses', 'actions', 'transactions', 'index_transactions', 'blocks'])
            assert.match(LATEST_ANCHOR_SQL, new RegExp('JOIN ' + join + '\\b'), join);
        assert.match(LATEST_ANCHOR_SQL,
            new RegExp('a\\.version ' + CHECKPOINT_SECTION_VERSIONS_SQL.replace(/[()]/g, '\\$&')));
        assert.match(LATEST_ANCHOR_SQL, /a\.chain IS NOT NULL/);
        assert.match(LATEST_ANCHOR_SQL, /a\.network = \?/);
        assert.doesNotMatch(LATEST_ANCHOR_SQL, /a\.version = 0/);
        assert.match(LATEST_ANCHOR_SQL, /s\.status IN \('valid', 'unverified'\)/);
        assert.match(LATEST_ANCHOR_SQL, /ORDER BY a\.block_index_doge DESC, a\.action_index DESC, a\.section_index DESC\s+LIMIT 1/);
    });
});
