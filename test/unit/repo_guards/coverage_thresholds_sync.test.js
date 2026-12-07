// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  COVERAGE_TEST_PATTERNS,
  listCoverageTests,
  selectShard,
} = require('../../../bin/coverage-shard');

// The coverage ratchet keeps its floors in bin/coverage-thresholds.json and mirrors
// them in the local coverage:check command and the CI merged-report command. A guard
// binds all three so a floor cannot describe a ratchet neither venue is running.
// The failure mode is not hypothetical: xchain-dashboard's ci.yml called a
// coverage:check script that did not exist in that repo at all, a job that could only
// ever exit 1, and the missing-script case is asserted here for that reason.
describe('coverage ratchet floors', () => {
  const repoRoot = path.join(__dirname, '..', '..', '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const declared = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'bin', 'coverage-thresholds.json'), 'utf8'),
  );
  const workflow = fs.readFileSync(
    path.join(repoRoot, '.github', 'workflows', 'ci.yml'),
    'utf8',
  );
  const mochaConfig = fs.readFileSync(path.join(repoRoot, '.mocharc.yml'), 'utf8');
  const mergeJob = workflow.slice(
    workflow.indexOf('\n  coverage-check:'),
    workflow.indexOf('\n  migration-pin:'),
  );

  it('ships the coverage:check script the local full venue invokes', () => {
    assert.equal(
      typeof (pkg.scripts || {})['coverage:check'],
      'string',
      'bin/ci-full.sh runs `npm run coverage:check`; without the script the tier can only exit 1',
    );
  });

  it('enforces every declared floor, at the declared value', () => {
    const commands = {
      'coverage:check': pkg.scripts['coverage:check'],
      'coverage-check job': mergeJob,
    };
    for (const metric of ['lines', 'statements', 'branches', 'functions']) {
      for (const [name, command] of Object.entries(commands)) {
        const flag = command.match(new RegExp('--' + metric + '\\s+([0-9.]+)'));
        assert.ok(flag, `${name} does not enforce --${metric}, so that floor is decorative`);
        assert.equal(
          Number(flag[1]),
          declared[metric],
          `${metric} floor drifted: thresholds.json says ${declared[metric]}, ${name} enforces ${flag[1]}`,
        );
      }
    }

    const scriptPatterns = [
      ...pkg.scripts['coverage:check'].matchAll(/'(test\/(?:unit|regression)\/[^']+\.test\.js)'/g),
    ]
      .map((match) => match[1]);
    const configPatterns = [...mochaConfig.matchAll(/^\s+-\s+(test\/\S+\.test\.js)\s*$/gm)]
      .map((match) => match[1]);
    const effectivePatterns = [...new Set([...configPatterns, ...scriptPatterns])].sort();
    assert.deepEqual(COVERAGE_TEST_PATTERNS.slice().sort(), effectivePatterns);

    const files = listCoverageTests(repoRoot);
    const shards = Array.from({ length: 4 }, (_unused, index) => selectShard(files, index + 1, 4));
    const dealt = shards.flat();
    assert.equal(new Set(dealt).size, dealt.length, 'a coverage test file lands in two shards');
    assert.deepEqual(dealt.slice().sort(), files, 'a coverage test file is missing from the shards');
    const sizes = shards.map((shard) => shard.length);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1);
    assert.match(workflow, /shard: \[1, 2, 3, 4\]/);
    assert.match(workflow, /coverage-shard\.js \$\{\{ matrix\.shard \}\} 4/);
    assert.match(workflow, /mocha --no-config --no-package --timeout 30000/);
    assert.match(workflow, /--require \.\/test\/helpers\/setup\.js/);
  });

  it('fails the job on a shortfall rather than only reporting it', () => {
    assert.match(pkg.scripts['coverage:check'], /--check-coverage/);
    assert.match(mergeJob, /--check-coverage/);
    assert.match(mergeJob, /needs:\s+coverage/);
    assert.match(mergeJob, /c8 report/);
    assert.match(mergeJob, /--all/);
    assert.match(mergeJob, /--include 'src\/\*\*\/\*\.js'/);
  });

  for (const scriptName of ['coverage', 'coverage:check']) {
    it(`${scriptName} loads the shared Mocha bootstrap`, () => {
      assert.match(pkg.scripts[scriptName], /--require\s+\.\/test\/helpers\/setup\.js(?:\s|$)/);
    });

    it(`${scriptName} includes files not loaded by the test suite`, () => {
      assert.match(pkg.scripts[scriptName], /(?:^|\s)c8\s+--all(?:\s|$)/);
    });
  }
});
