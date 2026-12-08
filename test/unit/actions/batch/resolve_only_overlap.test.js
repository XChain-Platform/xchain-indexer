// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// The three resolve-only reads an action handler makes (the ISSUE ticker lookups, the
// BATCH gas probe and the BATCH MINT cap) can overlap: a fee-quote dry run runs them
// while the block loop runs its own. Each read must suppress index id creation for
// itself only, so reads that settle out of order leave the shared instance flag false
// and the block loop never sees a suppression it did not ask for.

'use strict';

const assert = require('assert');
const Issue  = require('../../../../src/actions/issue/index.js');
const { probeTokenInfo } = require('../../../../src/actions/batch/fees.js');
const { probeTickerId }  = require('../../../../src/actions/batch/mint_cap.js');
const { indexIdCreationSuppressed } = require('../../../../src/db/index_tables/resolve_only.js');

// A db double whose read stays pending until the test settles it, recording whether
// suppression was in effect for the read as a create helper would see it.
function pendingDb(method) {
    const pending = [];
    const db = { suppressIndexIdCreation: false };
    db[method] = function () {
        const seen = indexIdCreationSuppressed(this);
        return new Promise((resolve) => pending.push({ seen, resolve }));
    };
    return { db, pending };
}

const SITES = [
    ['ISSUE resolveOnlyGetTokenInfo', 'getTokenInfo',
        (ctx) => Issue.prototype.resolveOnlyGetTokenInfo.call(ctx, 'NEWTICK', 1, 1)],
    ['BATCH probeTokenInfo', 'getTokenInfo',
        (ctx) => probeTokenInfo.call(ctx, 'NEWTICK', { BLOCK_INDEX: 1, ACTION_INDEX: 1 })],
    ['BATCH probeTickerId', 'getTickerId',
        (ctx) => probeTickerId.call(ctx, 'NEWTICK')],
];

describe('resolve-only reads never write the shared flag @regression @tier1', function () {
    for (const [name, method, call] of SITES) {
        it(name + ': overlapping reads settled out of order leave the shared flag false', async function () {
            const { db, pending } = pendingDb(method);
            const ctx = { indexerDb: db };

            const first  = call(ctx);
            const second = call(ctx);
            assert.strictEqual(pending.length, 2, 'both reads are in flight');
            assert.deepStrictEqual(pending.map((p) => p.seen), [true, true], 'each read ran resolve-only');

            pending[0].resolve('first');
            assert.strictEqual(await first, 'first');
            pending[1].resolve('second');
            assert.strictEqual(await second, 'second');

            assert.strictEqual(db.suppressIndexIdCreation, false, 'the shared flag is not left set');
            assert.strictEqual(indexIdCreationSuppressed(db), false, 'the next block read can create ids');
        });

        it(name + ': a read in flight does not suppress the block loop', async function () {
            const { db, pending } = pendingDb(method);
            const read = call({ indexerDb: db });

            assert.strictEqual(indexIdCreationSuppressed(db), false,
                'a concurrent caller outside the read creates ids normally');

            pending[0].resolve(null);
            await read;
        });
    }
});
