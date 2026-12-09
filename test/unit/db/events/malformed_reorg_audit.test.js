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
 **********************************************************************/

'use strict';

const assert = require('assert');

const Database = require('../../../../src/db');
const observability = require('../../../../src/observability');
const audit = require('../../../../src/db/events/malformed_reorg_audit.js');
const { buildHealthResponse } = require('../../../../src/api/health.js');

const METRIC_NAME = 'xchain_indexer_malformed_reorg_events_total';

function validRow(id, blockIndex) {
    return { id, data: JSON.stringify([{ block_index: blockIndex, block_hash: 'h' + blockIndex }]) };
}

function testDb(strictQuery) {
    return Object.assign(Object.create(Database.prototype), {
        doQueryStrict: strictQuery
    });
}

function testIndexer() {
    return {
        decoderDb: { circuitState: 'closed' },
        indexerDb: { circuitState: 'closed' },
        lastDecoderBlock: 20,
        decoderReorgHalted: false,
        stallReason: null,
        isSynced: () => false
    };
}

describe('malformed decoder REORG audit', function () {
    beforeEach(function () {
        observability._resetObservability();
        audit.resetForTests();
    });

    afterEach(function () {
        observability._resetObservability();
        audit.resetForTests();
    });

    it('counts a dropped id once across repeated reads and publishes metric and health fields', async function () {
        const db = testDb(async () => [{ id: 7, data: 'not-json{' }]);

        assert.deepStrictEqual(await db.getReorgsSince(null), []);
        assert.deepStrictEqual(await db.getReorgsSince(null), []);

        const snapshot = audit.snapshot();
        assert.strictEqual(snapshot.malformedReorgEventsDropped, 1);
        assert.strictEqual(snapshot.lastMalformedReorgEventId, 7);
        assert.ok(Number.isFinite(snapshot.lastMalformedReorgEventFirstSeenAt));
        assert.strictEqual(observability.getRegistry().get(METRIC_NAME).get(), 1);

        const health = await buildHealthResponse({
            indexer: testIndexer(), indexerRunning: true, indexerError: null,
            lastIndexedBlock: 10, inFlightBlock: null, now: 1000, reorgStats: null
        });
        assert.strictEqual(health.malformedReorgEventsDropped, 1);
        assert.strictEqual(health.lastMalformedReorgEventId, 7);
    });

    it('does not count a valid partial initial scan', async function () {
        const db = testDb(async () => [validRow(6, 100)]);
        assert.deepStrictEqual(await db.getReorgsSince(null), [{ id: 6, block_index: 100 }]);
        assert.strictEqual(audit.snapshot().malformedReorgEventsDropped, 0);
    });

    it('does not count when the cursor guard rejects a decoder rebuild before the scan', async function () {
        const db = testDb(async () => []);
        await assert.rejects(() => db.getReorgsSince(50), /Reorg cursor incoherent/);
        assert.strictEqual(audit.snapshot().malformedReorgEventsDropped, 0);
    });

    it('does not count when the decoder REORG read fails', async function () {
        const db = testDb(async () => { throw new Error('decoder read fault'); });
        await assert.rejects(() => db.getReorgsSince(null), /decoder read fault/);
        assert.strictEqual(audit.snapshot().malformedReorgEventsDropped, 0);
    });
});
