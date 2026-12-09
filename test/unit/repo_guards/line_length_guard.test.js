/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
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
 * Verifies the Mocha process-output line-length guard in child runs.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '../../..');
// Resolves the mocha entry directly: require.main is unset when mocha loads specs through its ESM path.
const MOCHA = require.resolve('mocha/bin/mocha.js');
const SETUP = path.join(REPO, 'test', 'helpers', 'setup.js');
const FIXTURE = path.join(REPO, 'test', 'fixtures', 'line_guard', 'line_output.fixture.js');

function runFixture(output){
    const childEnv = Object.assign({}, process.env, { XCHAIN_LINE_GUARD_FIXTURE_OUTPUT: output });
    return spawnSync(process.execPath, [MOCHA, '--no-config', '--timeout', '5000',
        '--require', SETUP, FIXTURE], {
        cwd: REPO,
        encoding: 'utf8',
        env: childEnv,
        timeout: 30000
    });
}

function combinedOutput(result){
    return (result.stdout || '') + (result.stderr || '');
}

describe('line-length guard child process', function(){
    this.timeout(30000);

    it('fails an oversized stdout line with a named verdict', function(){
        const result = runFixture('long');
        const output = combinedOutput(result);
        assert.strictEqual(result.error, undefined);
        assert.notStrictEqual(result.status, 0);
        assert.match(output, /LINE-LENGTH GUARD/);
        assert.match(output, /stdout line length 20000/);
        assert.match(output, /line-length guard child fixture writes the requested stdout line/);
        assert.match(output, /preview: "x{120}"/);
        assert.match(output, /\.\.\.\[19488 more characters\]/);

        const split = runFixture('split');
        assert.strictEqual(split.error, undefined);
        assert.notStrictEqual(split.status, 0);
        assert.match(combinedOutput(split), /stdout line length 20000/);

        const stderr = runFixture('stderr');
        assert.strictEqual(stderr.error, undefined);
        assert.notStrictEqual(stderr.status, 0);
        assert.match(combinedOutput(stderr), /stderr line length 20000/);
    });

    it('allows short stdout lines', function(){
        const result = runFixture('short');
        assert.strictEqual(result.error, undefined);
        assert.strictEqual(result.status, 0, combinedOutput(result));
        assert.doesNotMatch(combinedOutput(result), /LINE-LENGTH GUARD/);
    });
});
