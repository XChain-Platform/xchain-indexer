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
 *
 * Union merge of list membership arrays.
 *
 ********************************************************************/

'use strict';

// Ordered member-root read shared with admission (memberRoots[0] sets the union's type).
const { getUnionMemberRoots } = require('./membership');

// Distinct items across every member, ascending by UTF-8 byte order (the order COLLATE
// utf8_bin gives). A member that is not an array throws a TypeError so the caller decides
// what an unreadable member means. Returns a new array and leaves the input untouched.
function mergeUnionMembers(lists) {
  const distinct = new Set();
  for (const members of lists) {
    if (!Array.isArray(members)) {
      throw new TypeError('union member must be an array');
    }
    for (const item of members) distinct.add(item);
  }
  return [...distinct]
    .map((item) => ({ item, bytes: Buffer.from(item, 'utf8') }))
    .sort((a, b) => Buffer.compare(a.bytes, b.bytes))
    .map((entry) => entry.item);
}

async function getUnionResolution(db, actionIndex, storedType, blockIndex) {
  if (Number(storedType) !== 3) return null;

  const rootIndex = await db.getListRootIndex(actionIndex);
  const roots = await db.doQuery(
    `SELECT l.action_index
     FROM lists l
     INNER JOIN index_statuses s ON (s.id=l.status_id)
     WHERE l.action_index=?
       AND l.list_action_index IS NULL
       AND l.type=3
       AND s.status='valid'
     LIMIT 1`,
    [rootIndex]
  );
  if (roots.length === 0) return null;

  const memberRows = await db.doQuery(
    `SELECT item_id AS action_index
     FROM list_items
     WHERE action_index=?
     ORDER BY item_id ASC
     LIMIT 1`,
    [rootIndex]
  );
  if (memberRows.length === 0) return null;
  const firstMemberRoot = String(memberRows[0].action_index);
  const getStoredType = db.getListStoredType;
  const memberType = await getStoredType.call(db, firstMemberRoot, blockIndex);
  if (memberType !== 1 && memberType !== 2) return null;
  return { rootIndex, memberType };
}

async function readUnionMembers(db, headIndex, blockIndex, atBlock) {
  const memberRoots = await getUnionMemberRoots(db, headIndex);
  const lists = [];
  for (const memberRoot of memberRoots) {
    lists.push(atBlock
      ? await db.getListAtBlock(memberRoot, blockIndex)
      : await db.getList(memberRoot, blockIndex));
  }
  return mergeUnionMembers(lists);
}

async function readUnionMemberIds(db, headIndex, blockIndex) {
  const memberRoots = await getUnionMemberRoots(db, headIndex);
  const distinct = new Set();
  for (const memberRoot of memberRoots) {
    const ids = await db.getListItemIds(memberRoot, blockIndex);
    if (!Array.isArray(ids)) throw new TypeError('union member ids must be an array');
    for (const id of ids) distinct.add(Number(id));
  }
  return [...distinct].sort((a, b) => a - b);
}

async function readListItemIds(db, actionIndex, blockIndex, isRejected, resolveReadIndex) {
  const resolution = {};
  const type = await db.getListType(actionIndex, blockIndex, resolution);
  if (!type && await isRejected(db, actionIndex, blockIndex)) return null;
  if (!type) return [];
  const resolved = await resolveReadIndex(db, actionIndex, blockIndex);
  if (resolution.union) return readUnionMemberIds(db, resolved, blockIndex);
  // Membership feeds a Set lookup, so engine row order cannot change a verdict.
  const rows = await db.doQuery(
    'SELECT item_id FROM list_items WHERE action_index=?', [resolved]);
  return rows.map((row) => Number(row.item_id)).sort((a, b) => a - b);
}

module.exports = {
  mergeUnionMembers, getUnionResolution, readUnionMembers, readUnionMemberIds, readListItemIds
};
