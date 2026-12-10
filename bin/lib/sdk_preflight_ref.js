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

const { execFileSync } = require('node:child_process');

// Read the checked-out branch name; a detached or unreadable HEAD yields an empty name.
function readCurrentBranch(cwd = process.cwd()) {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch (_error) {
    return '';
  }
}

// Pick the SDK ref by the workflow rule: release and hotfix use the sibling, master uses master.
// (Reads no environment variable, so the env-var documentation gate has nothing new to scan.)
function resolveSdkRef({ currentBranch, pinnedRef }) {
  const branch = String(currentBranch || '').trim();
  if (/^(?:release|hotfix)\//.test(branch)) return 'HEAD';
  if (branch === 'master') return 'master';
  return pinnedRef;
}

// Print the chosen ref for ci-full.sh; refuse anything but a 40-hex workflow pin.
function main() {
  const pinnedRef = process.argv[2];
  if (!/^[0-9a-f]{40}$/.test(pinnedRef || '')) return 2;
  process.stdout.write(resolveSdkRef({ currentBranch: readCurrentBranch(), pinnedRef }));
  return 0;
}

if (require.main === module) process.exitCode = main();

module.exports = { readCurrentBranch, resolveSdkRef };
