#!/usr/bin/env node
/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 *********************************************************************/

'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Keep this list byte-for-byte equivalent to the test globs in coverage:check.
// The repo guard proves the sorted, round-robin deal is an exact partition.
const COVERAGE_TEST_PATTERNS = [
  'test/unit/**/*.test.js',
  'test/unit/*.test.js',
  'test/regression/**/*.test.js',
];

/** @returns {string[]} every coverage test file, in stable repository-relative order. */
function listCoverageTests(repoRoot = path.join(__dirname, '..')) {
  const files = [];
  for (const relativeRoot of ['test/unit', 'test/regression']) {
    const absoluteRoot = path.join(repoRoot, relativeRoot);
    const pending = [absoluteRoot];
    while (pending.length) {
      const directory = pending.pop();
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) pending.push(absolute);
        else if (entry.isFile() && entry.name.endsWith('.test.js')) {
          files.push(path.relative(repoRoot, absolute).split(path.sep).join('/'));
        }
      }
    }
  }
  return files.sort();
}

/** @returns {string[]} one 1-based shard from a stable round-robin partition. */
function selectShard(files, shard, total) {
  if (!Number.isInteger(shard) || !Number.isInteger(total) || total < 1 || shard < 1 || shard > total) {
    throw new Error('shard and total must be integers with 1 <= shard <= total');
  }
  return files.filter((_file, index) => index % total === shard - 1);
}

function main() {
  const shard = Number(process.argv[2]);
  const total = Number(process.argv[3]);
  try {
    for (const file of selectShard(listCoverageTests(), shard, total)) console.log(file);
  } catch (error) {
    console.error(`coverage-shard: ${error.message}`);
    process.exitCode = 2;
  }
}

module.exports = { COVERAGE_TEST_PATTERNS, listCoverageTests, selectShard };

if (require.main === module) main();
