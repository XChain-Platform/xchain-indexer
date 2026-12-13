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
 **********************************************************************
 * Unit: a sanity mismatch that repeats on one block raises a named alarm
 */

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const blockFaultMethods = require('../../../../src/XChainIndexer/block_faults');
const { getLogger } = require('../../../../src/observability/index.js');

const SANITY = () => new Error('SanityError: total supply does not match token supply : FOO (99 != 100)');

function makeIndexer() {
    return Object.assign({}, blockFaultMethods, {
        config: { BLOCK_CHECK_INTERVAL: 6000, COIN: 'BTC', NETWORK: 'regtest' },
        stallReason: null,
        stallClearsAt: null,
        util: { logError: () => {} }
    });
}

describe('repeated sanity mismatch alarm @regression @tier1', function () {
    let errors, metrics, original;
    beforeEach(function () {
        original = { error: getLogger().error, info: getLogger().info };
        errors = [];
        metrics = [];
        getLogger().error = (msg) => { errors.push(String(msg)); };
        getLogger().info = (msg) => { if (String(msg).startsWith('[METRIC]')) metrics.push(JSON.parse(String(msg).slice(9))); };
    });
    afterEach(function () { Object.assign(getLogger(), original); });

    const alarms = () => errors.filter(line => line.includes('BLOCK SANITY REPEAT'));

    it('alarms once on the repeat, and keeps the recorded reason and the retry', function () {
        const indexer = makeIndexer();
        indexer.noteBlockFault(SANITY(), 500);
        assert.deepStrictEqual(alarms(), []);
        assert.strictEqual(indexer.stallReason, null);

        indexer.noteBlockFault(SANITY(), 500);
        indexer.noteBlockFault(SANITY(), 500);
        assert.strictEqual(alarms().length, 1);
        assert.match(alarms()[0], /after 500/);
        assert.match(alarms()[0], /FOO \(99 != 100\)/);
        assert.strictEqual(indexer.stallReason, 'parse_exception: ' + SANITY().message);
        assert.deepStrictEqual(metrics.map(m => [m.metric, m.after_block, m.chain, m.network]),
            [['block_sanity_repeat', 500, 'BTC', 'regtest']]);
    });

    it('stays quiet for a repeated fault that is not a sanity mismatch', function () {
        const indexer = makeIndexer();
        indexer.noteBlockFault(new Error('lookup failed'), 9);
        indexer.noteBlockFault(new Error('lookup failed'), 9);
        assert.deepStrictEqual(alarms(), []);
        assert.deepStrictEqual(metrics, []);
    });

    it('alarms again for a sanity mismatch on a later block', function () {
        const indexer = makeIndexer();
        indexer.noteBlockFault(SANITY(), 500);
        indexer.noteBlockFault(SANITY(), 500);
        indexer.noteBlockFault(SANITY(), 501);
        indexer.noteBlockFault(SANITY(), 501);
        assert.strictEqual(alarms().length, 2);
    });
});
