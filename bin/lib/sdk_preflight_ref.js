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

function branchFromRef(ref) {
  const value = String(ref || '').trim();
  if (value.startsWith('refs/heads/')) return value.slice('refs/heads/'.length);
  if (value.startsWith('origin/')) return value.slice('origin/'.length);
  return value;
}

function branchFromRefspec(refspec) {
  const fields = String(refspec || '').trim().split(/\s+/).filter(Boolean);
  const target = fields.length >= 3
    ? fields[2]
    : String(fields[0] || '').split(':').at(-1);
  return branchFromRef(target);
}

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

function resolveBranch(env, currentBranch) {
  const direct = env.CI_BRANCH || env.GITHUB_HEAD_REF;
  if (direct) return branchFromRef(direct);
  const pushed = env.CI_PUSH_REFSPEC || env.PUSH_REFSPEC || env.CI_PUSH_REF || env.PUSH_REF;
  if (pushed) return branchFromRefspec(pushed);
  return branchFromRef(env.GITHUB_REF_NAME || env.GITHUB_REF || currentBranch);
}

function resolveSdkRef({ env = process.env, currentBranch, pinnedRef }) {
  const branch = resolveBranch(env, currentBranch);
  if (/^(?:release|hotfix)\//.test(branch)) return 'HEAD';
  if (branch === 'master' || env.GITHUB_BASE_REF === 'master') return 'master';
  return pinnedRef;
}

function main() {
  const pinnedRef = process.argv[2];
  if (!/^[0-9a-f]{40}$/.test(pinnedRef || '')) return 2;
  process.stdout.write(resolveSdkRef({
    currentBranch: readCurrentBranch(),
    pinnedRef
  }));
  return 0;
}

if (require.main === module) process.exitCode = main();

module.exports = {
  branchFromRef,
  branchFromRefspec,
  readCurrentBranch,
  resolveBranch,
  resolveSdkRef
};
