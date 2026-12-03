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
const sinon = require('sinon');

const anchorDb = require('../../../src/db/anchors/index.js');
const mirrorReads = require('../../../src/db/database/mirror_reads.js');
const capabilities = require('../../../src/db/capabilities/index.js');

const HUGE = '9'.repeat(310);

function rejectingQuery(){
    return sinon.stub().callsFake(async (_sql, args) => {
        if(args.some((value) => typeof value === 'number' && !Number.isFinite(value)))
            throw new Error('Unknown column Infinity');
        return [];
    });
}

describe('non-finite numeric query keys never reach SQL @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('answers no anchor parent, chunks, or reissue heads for an infinite batch sequence', async function () {
        const doQuery = rejectingQuery();
        const ctx = { config: { NETWORK: 'regtest' }, doQuery };
        assert.strictEqual(await anchorDb.getAnchorV1ByBatchSeq.call(ctx, HUGE), null);
        assert.deepStrictEqual(await mirrorReads.getAnchorChunks.call(ctx, HUGE, 'author', 2, false), []);
        assert.deepStrictEqual(await mirrorReads.getArchiveHeadsByAuthorAndSeq.call(ctx, 'author', HUGE), []);
        assert.strictEqual(doQuery.callCount, 0);
    });

    it('answers no capability rows for an infinite snapshot block', async function () {
        const doQueryStrict = rejectingQuery();
        const ctx = {
            config: { VALIDATOR_QUERY_LIMIT: 1000 },
            assertCapabilityProofNotHeld: sinon.stub(),
            mirrorDb: () => ({ doQueryStrict })
        };
        assert.deepStrictEqual(await capabilities.getCapabilitySnapshotWeights.call(ctx, 'xcall', HUGE), []);
        assert.deepStrictEqual(await capabilities.getCapabilitySnapshotValidators.call(ctx, 'xcall', HUGE), []);
        assert.strictEqual(doQueryStrict.callCount, 0);
        assert.strictEqual(ctx.assertCapabilityProofNotHeld.callCount, 2);
    });

    it('still binds an ordinary finite key', async function () {
        const doQuery = rejectingQuery();
        const ctx = { config: { NETWORK: 'regtest' }, doQuery };
        assert.strictEqual(await anchorDb.getAnchorV1ByBatchSeq.call(ctx, '7'), null);
        assert.strictEqual(doQuery.callCount, 1);
        assert.ok(doQuery.firstCall.args[1].includes(7));
    });
});
