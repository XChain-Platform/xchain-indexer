// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// LIST's per-item edit and invalid tables against an item spelled like an
// Object.prototype member, on both sides of the own-key activation, armed
// through the anchor row root row's regtest variable.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData, createTokenInfo } = require('../../../../fixtures/mocks');
const { SOURCE, makeListContext } = require('./helpers/list_context.js');

const ENV = 'XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION';
const HEIGHT = 100;

// Parse one TYPE 1 create of items at blockIndex under the arm; answer the STATUS and the
// items each per-row writer received.
async function createTickList(items, blockIndex, tokenFor) {
    const { indexer, handler } = makeListContext();
    indexer.indexerDb.getTokenInfo.callsFake(async (tick) => tokenFor(tick));
    indexer.indexerDb.isActionAllowed.resolves(true);
    const data = createBaseData({ ACTION: 'LIST', FORMAT: 0, SOURCE, BLOCK_INDEX: blockIndex });
    const saved = process.env[ENV];
    process.env[ENV] = String(HEIGHT);
    try {
        await handler.parse(['0', '1', ''].concat(items), data, null);
    } finally {
        if (saved === undefined) delete process.env[ENV];
        else process.env[ENV] = saved;
    }
    const firstArgs = (stub) => stub.getCalls().map((call) => call.args[1]);
    return {
        status: data['STATUS'],
        edits: firstArgs(indexer.indexerDb.createListEdit),
        items: firstArgs(indexer.indexerDb.createListItem),
        invalid: firstArgs(indexer.indexerDb.createListItemInvalid),
    };
}

const known = (tick) => createTokenInfo({ TICK: tick, TICK_ID: 1 });

describe('LIST prototype-named items @regression @tier1', function () {
    afterEach(function () {
        sinon.restore();
    });

    it('drops a __proto__ item below the activation and records it from the activation', async function () {
        const below = await createTickList(['__proto__', 'TEST'], HEIGHT - 1, known);
        assert.strictEqual(below.status, 'valid');
        assert.deepStrictEqual(below.edits, ['TEST']);
        assert.deepStrictEqual(below.items, ['TEST']);

        const at = await createTickList(['__proto__', 'TEST'], HEIGHT, known);
        assert.strictEqual(at.status, 'valid');
        assert.deepStrictEqual(at.edits, ['__proto__', 'TEST']);
        assert.deepStrictEqual(at.items, ['__proto__', 'TEST']);
    });

    it('records an unknown __proto__ item as invalid only from the activation', async function () {
        const unknown = (tick) => (tick === '__proto__' ? null : known(tick));
        const below = await createTickList(['__proto__', 'TEST'], HEIGHT - 1, unknown);
        assert.deepStrictEqual(below.invalid, []);

        const at = await createTickList(['__proto__', 'TEST'], HEIGHT, unknown);
        assert.strictEqual(at.invalid.length, 1);
        assert.match(String(at.invalid[0]), /__proto__/);
        assert.deepStrictEqual(at.items, ['TEST']);
    });

    it('keeps every other item unchanged on both sides', async function () {
        const items = ['constructor', 'toString', 'hasOwnProperty', 'TEST'];
        for (const blockIndex of [HEIGHT - 1, HEIGHT]) {
            const result = await createTickList(items, blockIndex, known);
            assert.strictEqual(result.status, 'valid', String(blockIndex));
            assert.deepStrictEqual(result.items, items, String(blockIndex));
            assert.deepStrictEqual(result.edits, items, String(blockIndex));
        }
    });
});
