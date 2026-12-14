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
const { execFileSync } = require('node:child_process');

const DEFAULT_INDEXER = path.resolve(__dirname, '..');
const HUB_DB_SYNC_PATH = /^src\/hub\/hub_db_sync(?:\.js|\/.*\.js)$/;

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
}

function isCommit(root, revision) {
  try {
    git(root, ['cat-file', '-e', `${revision}^{commit}`]);
    return true;
  } catch (_error) {
    return false;
  }
}

function mergeBase(root, revision) {
  try {
    return git(root, ['merge-base', 'HEAD', revision]) || null;
  } catch (_error) {
    return null;
  }
}

function remoteDevelopRefs(root) {
  try {
    return git(root, ['for-each-ref', '--format=%(refname)', 'refs/remotes'])
      .split('\n')
      .filter((ref) => /^refs\/remotes\/[^/]+\/develop$/.test(ref))
      .filter((ref) => ref !== 'refs/remotes/origin/develop')
      .sort();
  } catch (_error) {
    return [];
  }
}

function resolveBase(root, requested = {}, attempted = []) {
  const candidates =
    typeof requested === 'string' ? { explicit: requested } : requested;
  for (const [label, revision] of [
    ['--base', candidates.explicit],
    ['PROM_CI_BASE_SHA', candidates.push],
  ]) {
    if (!revision) continue;
    attempted.push(`${label} ${revision}`);
    if (isCommit(root, revision)) return revision;
  }
  for (const revision of ['origin/develop', ...remoteDevelopRefs(root), 'develop']) {
    attempted.push(revision);
    const base = mergeBase(root, revision);
    if (base) return base;
  }
  return null;
}

function changedHubDbSyncFiles(root, base) {
  const output = execFileSync(
    'git',
    ['-C', root, 'diff', '--no-renames', '--name-only', '-z', `${base}...HEAD`],
  );
  return output.toString('utf8').split('\0').filter((file) => HUB_DB_SYNC_PATH.test(file));
}

// List every canonical file at HEAD (the set a diff from an empty base yields).
function allHubDbSyncFiles(root) {
  const output = execFileSync('git', ['-C', root, 'ls-tree', '-r', '--name-only', '-z', 'HEAD']);
  return output.toString('utf8').split('\0').filter((file) => HUB_DB_SYNC_PATH.test(file));
}

function sameFile(left, right) {
  if (!fs.existsSync(left) || !fs.existsSync(right)) {
    return !fs.existsSync(left) && !fs.existsSync(right);
  }
  return fs.readFileSync(left).equals(fs.readFileSync(right));
}

function companionRef(spec, sibling) {
  let fallback = null;
  const explicit = [];
  for (const token of String(spec || '').split(/[\s,;]+/)) {
    if (!token || token.startsWith('#')) continue;
    const separator = token.indexOf('=');
    const name = separator === -1 ? token : token.slice(0, separator);
    const revision = separator === -1 ? 'HEAD' : token.slice(separator + 1) || 'HEAD';
    if (name === '*' || name.toLowerCase() === 'all') fallback = revision;
    else explicit.push([name, revision]);
  }
  const match = explicit.find(([name]) => name === sibling);
  return match ? match[1] : fallback;
}

function fileAtRevision(root, revision, relative) {
  try {
    return execFileSync('git', ['-C', root, 'show', `${revision}:${relative}`]);
  } catch (_error) {
    return null;
  }
}

function sameFileAtRevision(left, rightRoot, revision, relative) {
  if (!fs.existsSync(left)) return fileAtRevision(rightRoot, revision, relative) === null;
  const right = fileAtRevision(rightRoot, revision, relative);
  return right !== null && fs.readFileSync(left).equals(right);
}

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== '--base' || !args[index + 1]) {
      throw new Error('usage: check-hub-db-sync-explorer-twins.js [--base SHA]');
    }
    options.base = args[index + 1];
    index += 1;
  }
  return options;
}

function main(args = process.argv.slice(2), env = process.env) {
  let options;
  try {
    options = parseArgs(args);
  } catch (error) {
    console.error(error.message);
    return 2;
  }

  const indexer = path.resolve(env.XCHAIN_INDEXER_PATH || DEFAULT_INDEXER);
  const explorer = path.resolve(
    env.XCHAIN_EXPLORER_PATH || path.join(indexer, '..', 'xchain-explorer'),
  );
  const explorerRef =
    companionRef(env.CI_SIBLING_PINS, path.basename(explorer)) ||
    companionRef(env.CI_COMPANIONS, path.basename(explorer));
  if (explorerRef && !isCommit(explorer, explorerRef)) {
    console.error(
      `hub_db_sync twin guard: companion ref ${explorerRef} does not resolve in ` +
        path.basename(explorer),
    );
    return 2;
  }
  const attempted = [];
  const base = resolveBase(
    indexer,
    { explicit: options.base, push: env.PROM_CI_BASE_SHA },
    attempted,
  );
  // Check the full tree when no base resolves (a new-branch push has none).
  if (!base) {
    console.error(
      `hub_db_sync twin guard: no base resolved; tried ${attempted.join(', ')}; checking the full tree`,
    );
  }

  let changed;
  try {
    changed = base ? changedHubDbSyncFiles(indexer, base) : allHubDbSyncFiles(indexer);
  } catch (error) {
    const range = base ? `${base}...HEAD` : 'HEAD';
    console.error(`hub_db_sync twin guard: could not inspect ${range}: ${error.message}`);
    return 2;
  }

  let drift = false;
  for (const file of changed) {
    const matches = explorerRef
      ? sameFileAtRevision(path.join(indexer, file), explorer, explorerRef, file)
      : sameFile(path.join(indexer, file), path.join(explorer, file));
    if (!matches) {
      console.log(
        `DRIFT: ${path.basename(explorer)}/${file} differs from canonical ` +
          `${path.basename(indexer)}/${file}`,
      );
      drift = true;
    }
  }
  if (drift) return 1;

  const at = explorerRef ? ` at companion ref ${explorerRef}` : '';
  if (!base) {
    console.log(
      `OK: no push base; all ${changed.length} canonical hub_db_sync explorer twin(s) are ` +
        `byte-identical${at} (full-tree check).`,
    );
    return 0;
  }
  console.log(
    changed.length
      ? `OK: ${changed.length} changed canonical hub_db_sync explorer twin(s) are byte-identical` +
        `${explorerRef ? ` at companion ref ${explorerRef}` : ''}.`
      : 'OK: no canonical hub_db_sync files changed in the pushed range.',
  );
  return 0;
}

if (require.main === module) process.exitCode = main();

module.exports = {
  allHubDbSyncFiles,
  changedHubDbSyncFiles,
  companionRef,
  fileAtRevision,
  main,
  mergeBase,
  remoteDevelopRefs,
  resolveBase,
  sameFile,
  sameFileAtRevision,
};
