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
 * Unit: a second watchdog fault on the same block raises a specific alarm
 */

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const blockFaultMethods = require('../../../../src/XChainIndexer/block_faults');
const { getLogger } = require('../../../../src/observability/index.js');

const WATCHDOG = block => new Error('Watchdog timeout: block ' + block + ' exceeded 1800000ms');

function makeIndexer() {
    return Object.assign({}, blockFaultMethods, {
        config: { BLOCK_CHECK_INTERVAL: 6000 },
        stallReason: null,
        stallClearsAt: null,
        util: { logError: () => {} }
    });
}

// Capture error log lines for one describe and return the filter for the watchdog alarm.
function captureAlarms() {
    let errors;
    let original;
    beforeEach(function () {
        original = getLogger().error;
        errors = [];
        getLogger().error = (msg) => { errors.push(String(msg)); };
    });
    afterEach(function () { getLogger().error = original; });
    return () => errors.filter(line => line.includes('BLOCK WATCHDOG REPEATED'));
}

describe('repeated block watchdog fault alarm @regression @tier1', function () {
    const alarms = captureAlarms();

    it('stays quiet on the first watchdog fault and alarms on the second', function () {
        const indexer = makeIndexer();
        indexer.noteBlockFault(WATCHDOG(56573), 56572);
        assert.deepStrictEqual(alarms(), []);

        indexer.noteBlockFault(WATCHDOG(56573), 56572);
        assert.strictEqual(alarms().length, 1);
        assert.match(alarms()[0], /block 56573/);
        assert.match(alarms()[0], /2 times/);
        assert.match(alarms()[0], /1800000ms/);
        assert.ok(String(indexer.stallReason).startsWith('parse_exception: Watchdog timeout'),
            'the existing wedge reason stays the health signal');
    });

    it('counts every further repeat on the same block', function () {
        const indexer = makeIndexer();
        for (let i = 0; i < 3; i++) indexer.noteBlockFault(WATCHDOG(56573), 56572);
        assert.strictEqual(alarms().length, 2);
        assert.match(alarms()[1], /3 times/);
    });

    it('does not count watchdog faults on different blocks together', function () {
        const indexer = makeIndexer();
        indexer.noteBlockFault(WATCHDOG(10), 9);
        indexer.noteBlockFault(WATCHDOG(11), 10);
        assert.deepStrictEqual(alarms(), []);
    });

    it('does not raise the watchdog alarm for an ordinary repeated fault', function () {
        const indexer = makeIndexer();
        indexer.noteBlockFault(new Error('lookup failed'), 9);
        indexer.noteBlockFault(new Error('lookup failed'), 9);
        assert.deepStrictEqual(alarms(), []);
    });
});

describe('watchdog fault count restart @regression @tier1', function () {
    const alarms = captureAlarms();

    it('restarts the count after a different fault intervenes', function () {
        const indexer = makeIndexer();
        indexer.noteBlockFault(WATCHDOG(56573), 56572);
        indexer.noteBlockFault(new Error('other'), 56572);
        indexer.noteBlockFault(WATCHDOG(56573), 56572);
        assert.deepStrictEqual(alarms(), []);
    });

    it('restarts the count after a specialized fault intervenes', function () {
        const indexer = makeIndexer();
        const halt = Object.assign(new Error('QUORUM'), { name: 'ListShareHaltError', reason: 'QUORUM' });
        indexer.noteBlockFault(WATCHDOG(56573), 56572);
        indexer.noteBlockFault(halt, 56572);
        indexer.noteBlockFault(WATCHDOG(56573), 56572);
        assert.deepStrictEqual(alarms(), []);
    });
});
