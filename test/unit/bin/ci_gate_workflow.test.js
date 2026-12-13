/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 ********************************************************************/

'use strict';

// The GitHub test gate runs `npm run ci` through bin/ci_shard.js. Branch
// protection requires the check by the name `ci / test` and the coverage jobs
// wait on the job id `ci`, so both are held here. The shard count is held to the
// count the pre-push venue gate deals on its own, so GitHub runs the file groups
// the venue already ran, and the dealing must stay an exact partition.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { splitChain, shardCount, dealShards, partitionError, collectMain } = require('../../../bin/ci_shard.js');

const REPO = path.resolve(__dirname, '..', '..', '..');
const WORKFLOW = fs.readFileSync(path.join(REPO, '.github', 'workflows', 'ci.yml'), 'utf8');
const CI = require(path.join(REPO, 'package.json')).scripts.ci;

/** @returns {string} one job's block of ci.yml, from its id line to the next job id. */
function jobBlock(workflow, id) {
    const start = workflow.indexOf(`\n  ${id}:\n`);
    if (start === -1) return '';
    const rest = workflow.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[A-Za-z0-9_-]+:\n/);
    return next === -1 ? rest : rest.slice(0, next + 1);
}

/** @returns {number|null} the quoted number a step's env key is set to. */
function envNumber(block, key) {
    const m = block.match(new RegExp(`^\\s+${key}: "(\\d+)"$`, 'm'));
    return m ? Number(m[1]) : null;
}

describe('bin/ci_shard: the GitHub test gate in ci.yml', function () {
    const gate = jobBlock(WORKFLOW, 'ci');

    it('reports the required check name under the job id the coverage jobs need', function () {
        assert.ok(gate, 'ci.yml has no job with the id `ci`');
        assert.match(gate, /^ {4}name: ci \/ test$/m);
        assert.doesNotMatch(gate, /^ {4}uses:/m, 'a reusable call would run the unsharded `npm run ci`');
        assert.match(jobBlock(WORKFLOW, 'coverage-shard'), /^ {4}needs: ci$/m);
    });

    it('runs the ci chain through the shard script with siblings checked out and strict', function () {
        assert.match(gate, /^ {8}run: node bin\/ci_shard\.js --run$/m);
        assert.match(gate, /uses: XChain-Platform\/\.github\/actions\/checkout-siblings@/);
        assert.match(gate, /^ {6}- name: Check out declared sibling repositories\n {8}id: siblings$/m);
        assert.match(gate, /XCHAIN_REQUIRE_SIBLINGS: \$\{\{ steps\.siblings\.outputs\.checked-out == '1' && '1' \|\| '' \}\}/);
        assert.match(gate, /node-version: "22\.23\.4"/);
    });

    it('deals the venue gate shard count as an exact partition, four shards at a time', function () {
        this.timeout(30000);
        const asked = envNumber(gate, 'CI_SHARDS');
        const jobs = envNumber(gate, 'CI_SHARD_JOBS');
        assert.ok(Number.isInteger(asked), 'the gate step sets no CI_SHARDS, so the count follows the host');
        const chain = splitChain(CI);
        assert.ok(chain, 'the ci script no longer has one main mocha step to shard');
        const { files } = collectMain(chain.main, REPO);
        assert.strictEqual(asked, shardCount({}, os.cpus().length, files.length),
            'CI_SHARDS differs from the count the venue gate deals, so GitHub would run other file groups');
        const shards = dealShards(files, asked);
        assert.strictEqual(shards.length, asked);
        assert.strictEqual(partitionError(files, shards), null);
        assert.strictEqual(jobs, 4, 'a GitHub-hosted ubuntu-latest runner has four cores');
    });
});
