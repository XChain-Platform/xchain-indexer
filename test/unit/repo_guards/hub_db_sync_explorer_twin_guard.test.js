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

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.join(__dirname, '..', '..', '..');
const guardScript = path.join(repoRoot, 'bin', 'check-hub-db-sync-explorer-twins.js');
const HERMETIC_ENV = (() => {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(CI_|PROM_CI_|XCHAIN_|GIT_)/.test(key)) continue;
    env[key] = value;
  }
  env.GIT_CONFIG_GLOBAL = '/dev/null';
  env.GIT_CONFIG_NOSYSTEM = '1';
  return env;
})();

function write(root, relative, contents = `${relative}\n`) {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
}

function twinFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-mirror-twins-'));
  const indexer = path.join(root, 'xchain-indexer');
  const explorer = path.join(root, 'xchain-explorer');
  for (const file of [
    'src/hub/hub_db_sync/live_events.js',
    'src/hub/hub_db_sync/chain_identity.js',
  ]) {
    write(indexer, file);
    write(explorer, file);
  }
  runGit(indexer, ['init', '--quiet']);
  runGit(indexer, ['config', 'user.email', 'guard@example.invalid']);
  runGit(indexer, ['config', 'user.name', 'Guard Test']);
  runGit(indexer, ['add', 'src']);
  runGit(indexer, ['commit', '--quiet', '-m', 'fixture base']);
  const base = runGit(indexer, ['rev-parse', 'HEAD']).stdout.trim();
  return { root, indexer, explorer, base };
}

function runGit(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    env: HERMETIC_ENV,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result;
}

function runGuard(fixture, { args = [], env = {} } = {}) {
  return spawnSync(process.execPath, [guardScript, ...args], {
    cwd: fixture.indexer,
    encoding: 'utf8',
    env: {
      ...HERMETIC_ENV,
      XCHAIN_INDEXER_PATH: fixture.indexer,
      XCHAIN_EXPLORER_PATH: fixture.explorer,
      PROM_CI_BASE_SHA: fixture.base,
      ...env,
    },
  });
}

describe('hub DB sync explorer twin guard', () => {
  it('is an indexer CI drift tier with the explorer checkout required', () => {
    const ci = fs.readFileSync(path.join(repoRoot, 'bin', 'ci-full.sh'), 'utf8');
    assert.match(ci, /need_sib[^\n]*xchain-explorer/);
    assert.match(
      ci,
      /run_tier "drift: changed hub_db_sync explorer twins" node bin\/check-hub-db-sync-explorer-twins\.js/,
    );
  });

  it('falls back to a local develop ref when origin/develop is absent', () => {
    const fixture = twinFixture();
    try {
      runGit(fixture.indexer, ['branch', 'develop', fixture.base]);
      const relative = 'src/hub/hub_db_sync/live_events.js';
      fs.appendFileSync(path.join(fixture.indexer, relative), 'canonical change\n');
      fs.appendFileSync(path.join(fixture.explorer, relative), 'canonical change\n');
      runGit(fixture.indexer, ['add', relative]);
      runGit(fixture.indexer, ['commit', '--quiet', '-m', 'change canonical part']);

      const result = runGuard(fixture, { env: { PROM_CI_BASE_SHA: '' } });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /1 changed canonical hub_db_sync explorer twin/);
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('checks every canonical twin when no base resolves', () => {
    const fixture = twinFixture();
    try {
      const result = runGuard(fixture, {
        args: ['--base', 'missing-explicit'],
        env: { PROM_CI_BASE_SHA: 'missing-push' },
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(
        result.stderr,
        /no base resolved; tried --base missing-explicit, PROM_CI_BASE_SHA missing-push, origin\/develop, develop/,
      );
      assert.match(
        result.stdout,
        /OK: no push base; all 2 canonical hub_db_sync explorer twin\(s\) are byte-identical \(full-tree check\)/,
      );
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('catches a drifted twin in the full-tree check when no base resolves', () => {
    const fixture = twinFixture();
    try {
      fs.appendFileSync(
        path.join(fixture.explorer, 'src', 'hub', 'hub_db_sync', 'chain_identity.js'),
        'pre-existing drift\n',
      );
      const result = runGuard(fixture, { env: { PROM_CI_BASE_SHA: '' } });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(
        result.stdout,
        /DRIFT: xchain-explorer\/src\/hub\/hub_db_sync\/chain_identity\.js differs from canonical xchain-indexer\/src\/hub\/hub_db_sync\/chain_identity\.js/,
      );
      assert.doesNotMatch(result.stdout, /live_events/);
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('keeps the valid push base ahead of develop fallbacks', () => {
    const fixture = twinFixture();
    try {
      const relative = 'src/hub/hub_db_sync/live_events.js';
      fs.appendFileSync(path.join(fixture.indexer, relative), 'canonical change\n');
      fs.appendFileSync(path.join(fixture.explorer, relative), 'canonical change\n');
      runGit(fixture.indexer, ['add', relative]);
      runGit(fixture.indexer, ['commit', '--quiet', '-m', 'change canonical part']);
      runGit(fixture.indexer, ['branch', 'develop', 'HEAD']);

      const result = runGuard(fixture);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /1 changed canonical hub_db_sync explorer twin/);
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('keeps an explicit base ahead of the push base', () => {
    const fixture = twinFixture();
    try {
      const relative = 'src/hub/hub_db_sync/live_events.js';
      fs.appendFileSync(path.join(fixture.indexer, relative), 'canonical change\n');
      fs.appendFileSync(path.join(fixture.explorer, relative), 'canonical change\n');
      runGit(fixture.indexer, ['add', relative]);
      runGit(fixture.indexer, ['commit', '--quiet', '-m', 'change canonical part']);

      const result = runGuard(fixture, { args: ['--base', 'HEAD'] });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /no canonical hub_db_sync files changed/);
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('checks only pushed canonical changes and names both drifted twin files', () => {
    const fixture = twinFixture();
    try {
      fs.appendFileSync(
        path.join(fixture.explorer, 'src', 'hub', 'hub_db_sync', 'chain_identity.js'),
        'pre-existing drift\n',
      );
      const unchanged = runGuard(fixture);
      assert.equal(unchanged.status, 0, unchanged.stdout + unchanged.stderr);
      assert.match(unchanged.stdout, /no canonical hub_db_sync files changed/);

      fs.appendFileSync(
        path.join(fixture.indexer, 'src', 'hub', 'hub_db_sync', 'live_events.js'),
        'canonical change\n',
      );
      runGit(fixture.indexer, ['add', 'src/hub/hub_db_sync/live_events.js']);
      runGit(fixture.indexer, ['commit', '--quiet', '-m', 'change canonical part']);

      const drift = runGuard(fixture);
      assert.equal(drift.status, 1, drift.stdout + drift.stderr);
      assert.match(
        drift.stdout,
        /DRIFT: xchain-explorer\/src\/hub\/hub_db_sync\/live_events\.js differs from canonical xchain-indexer\/src\/hub\/hub_db_sync\/live_events\.js/,
      );
      assert.doesNotMatch(drift.stdout, /chain_identity/);

      fs.copyFileSync(
        path.join(fixture.indexer, 'src', 'hub', 'hub_db_sync', 'live_events.js'),
        path.join(fixture.explorer, 'src', 'hub', 'hub_db_sync', 'live_events.js'),
      );
      const synced = runGuard(fixture);
      assert.equal(synced.status, 0, synced.stdout + synced.stderr);
      assert.match(synced.stdout, /1 changed canonical hub_db_sync explorer twin/);
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('rejects a pushed canonical file when its explorer twin is missing', () => {
    const fixture = twinFixture();
    try {
      const relative = 'src/hub/hub_db_sync/live_events.js';
      fs.appendFileSync(path.join(fixture.indexer, relative), 'canonical change\n');
      fs.rmSync(path.join(fixture.explorer, relative));
      runGit(fixture.indexer, ['add', relative]);
      runGit(fixture.indexer, ['commit', '--quiet', '-m', 'change canonical part']);

      const drift = runGuard(fixture);
      assert.equal(drift.status, 1, drift.stdout + drift.stderr);
      assert.match(
        drift.stdout,
        /DRIFT: xchain-explorer\/src\/hub\/hub_db_sync\/live_events\.js differs from canonical xchain-indexer\/src\/hub\/hub_db_sync\/live_events\.js/,
      );
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
