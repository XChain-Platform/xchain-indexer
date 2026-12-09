// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const GUARD = path.join(REPO_ROOT, 'test', 'helpers', 'indexer_env_guard.js');

function runGuard(args){
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [...process.execArgv, GUARD, ...args], {
            cwd: REPO_ROOT,
            stdio: ['ignore', 'ignore', 'pipe'],
            timeout: 120000,
        });
        let stderr = '';
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', reject);
        child.on('close', status => resolve({ status, stderr }));
    });
}

describe('indexer test environment isolation', function(){
    this.timeout(120000);

    it('loads every coverage shard without a coin or network leak', async function(){
        const results = await Promise.all([1, 2, 3, 4].map(shard =>
            runGuard([String(shard), '4'])));
        const failures = results.filter(result => result.status !== 0);
        assert.deepEqual(failures, []);
    });

    it('names a deliberate module-load leaker', async function(){
        const fixture = 'test/fixtures/indexer_env_leaker.fixture.js';
        const result = await runGuard(['--file', fixture]);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /indexer_env_leaker\.fixture\.js: load-time INDEXER_COIN default/);
    });
});
