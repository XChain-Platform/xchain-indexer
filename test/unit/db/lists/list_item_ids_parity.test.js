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
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const { getTestConfig } = require('../../../fixtures/config');
const Utility = require('../../../../src/utility');
const Database = require('../../../../src/db');

// Creates, edits (one REMOVE, one invalid), unions over them, a union edit and an
// invalid union, each with the block it landed in.
const rows = [
  { action_index: 10, list_action_index: null, type: 2, status: 'valid', block_index: 10 },
  { action_index: 11, list_action_index: 10, type: 2, status: 'valid', block_index: 110 },
  { action_index: 12, list_action_index: null, type: 2, status: 'valid', block_index: 12 },
  { action_index: 13, list_action_index: 12, type: 2, status: 'valid', block_index: 130 },
  { action_index: 14, list_action_index: 12, type: 2, status: 'invalid: ITEMS', block_index: 140 },
  { action_index: 20, list_action_index: null, type: 3, status: 'valid', block_index: 20 },
  { action_index: 50, list_action_index: null, type: 3, status: 'invalid: TYPE (unknown)', block_index: 50 },
  { action_index: 60, list_action_index: null, type: 3, status: 'valid', block_index: 60 },
  { action_index: 61, list_action_index: 60, type: 3, status: 'valid', block_index: 61 }
];

const items = {
  10: ['b', 'shared'],
  11: ['future', 'shared'],
  12: ['A', 'shared'],
  13: [],
  20: [10, 12],
  60: [10],
  61: [10, 12]
};

// Stored address row ids, one per distinct member string.
const ADDRESS_ROWS = ['A', 'b', 'future', 'shared'];
const idOf = (item) => ADDRESS_ROWS.indexOf(item) + 1;

function listQuery(normalized, args, rowFor) {
  if (/SELECT l\.type FROM lists l INNER JOIN index_statuses/i.test(normalized)) {
    const row = rowFor(args[0]);
    return row && row.status === 'valid' ? [{ type: row.type }] : [];
  }
  if (/SELECT type FROM lists WHERE action_index=/i.test(normalized)) {
    const row = rowFor(args[0]);
    return row ? [{ type: row.type }] : [];
  }
  if (/SELECT list_action_index FROM lists WHERE action_index=/i.test(normalized)) {
    const row = rowFor(args[0]);
    return row ? [{ list_action_index: row.list_action_index }] : [];
  }
  if (/SELECT l\.list_action_index FROM lists l INNER JOIN actions/i.test(normalized)) {
    const row = rowFor(args[0]);
    return row && row.block_index > Number(args[1]) ? [{ list_action_index: row.list_action_index }] : [];
  }
  if (/SELECT l\.action_index FROM lists l INNER JOIN index_statuses/i.test(normalized) &&
      /l\.list_action_index IS NULL/i.test(normalized)) {
    const row = rowFor(args[0]);
    return row && row.list_action_index === null && Number(row.type) === 3 && row.status === 'valid'
      ? [{ action_index: row.action_index }] : [];
  }
  return undefined;
}

function itemQuery(normalized, args) {
  if (/SELECT item_id AS action_index FROM list_items/i.test(normalized))
    return [...(items[String(args[0])] || [])].sort((a, b) => a - b).map((action_index) => ({ action_index }));
  if (/^SELECT item_id FROM list_items WHERE/i.test(normalized))
    return (items[String(args[0])] || []).map((item) => ({ item_id: idOf(item) }));
  if (/FROM list_items l/i.test(normalized))
    return (items[String(args[0])] || []).map((item) => ({ item }));
  return undefined;
}

function makeDb() {
  const config = getTestConfig();
  const util = new Utility();
  sinon.stub(util, 'logError');
  const db = new Database(null, null, null, null, null, { config, util });
  const rowFor = (index) => rows.find((row) => String(row.action_index) === String(index));
  sinon.stub(db, 'doQuery').callsFake(async (query, args) => {
    const normalized = query.replace(/\s+/g, ' ').trim();
    const listed = listQuery(normalized, args, rowFor);
    if (listed !== undefined) return listed;
    const itemized = itemQuery(normalized, args);
    if (itemized !== undefined) return itemized;
    if (/FROM lists l INNER JOIN index_statuses/i.test(normalized)) {
      return rows
        .filter((row) => String(row.list_action_index) === String(args[0]) && row.status === 'valid')
        .filter((row) => args.length < 2 || row.block_index <= Number(args[1]))
        .sort((left, right) => right.action_index - left.action_index)
        .map((row) => ({ action_index: row.action_index, status: row.status }));
    }
    return [];
  });
  return db;
}

afterEach(function () { sinon.restore(); });

const CASES = [
  [10, undefined], [10, 100], [10, 200], [11, 200], [12, 100], [12, 200],
  [20, undefined], [20, 100], [20, 200], [60, 200], [61, 200], [50, undefined], [50, 100], [99, 100]
];

describe('getListItemIds parity with getList @regression @tier1', function () {
  for (const [actionIndex, blockIndex] of CASES) {
    it(`resolves list ${actionIndex} at block ${blockIndex} to the same stored rows`, async function () {
      const names = await makeDb().getList(actionIndex, blockIndex);
      const ids = await makeDb().getListItemIds(actionIndex, blockIndex);
      if (names === null) return assert.strictEqual(ids, null);
      assert.deepStrictEqual(ids, [...new Set(names.map(idOf))].sort((a, b) => a - b));
    });
  }

  it('follows the REMOVE edit with block context and the create without it', async function () {
    assert.deepStrictEqual(await makeDb().getListItemIds(12, 200), []);
    assert.deepStrictEqual(await makeDb().getListItemIds(12), [idOf('A'), idOf('shared')]);
  });
});
