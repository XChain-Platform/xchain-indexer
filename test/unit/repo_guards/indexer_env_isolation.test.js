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
const { spawnSync } = require('node:child_process');

describe('indexer test environment isolation', function(){
    it('restores the coin and network after the contract stats test', function(){
        const repoRoot = path.join(__dirname, '..', '..', '..');
        const result = spawnSync(process.execPath, [
            path.join(repoRoot, 'node_modules', 'mocha', 'bin', 'mocha.js'),
            '--no-config',
            '--no-package',
            '--timeout',
            '30000',
            '--require',
            './test/helpers/indexer_env_guard.js',
            'test/unit/stats/family_contract.test.js',
        ], {
            cwd: repoRoot,
            encoding: 'utf8',
            timeout: 120000,
        });
        assert.equal(result.status, 0, result.stdout + result.stderr);
    });
});
