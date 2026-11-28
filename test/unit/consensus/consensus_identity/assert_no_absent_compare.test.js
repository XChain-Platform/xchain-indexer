/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC, https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available; contact
 * legal@dankest.llc.
 *
 **********************************************************************
 * test/unit/consensus/consensus_identity/assert_no_absent_compare.test.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '../../../..');
const BIN = path.join(REPO, 'bin', 'consensus-identity.js');
const REGISTRY = path.join(REPO, 'src', 'consensus', 'gate_registry.js');
const RULES = path.join(REPO, 'src', 'consensus_rules_digest.js');
const KEY = 'price_pair_activation.PRICE_PAIR_WIDEN_ACTIVATION';

function absentRowPreload() {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'identity-absent-row-')), 'absent_row.js');
    fs.writeFileSync(file,
        'const reg = require(' + JSON.stringify(REGISTRY) + ');\n'
        + 'const absent = require(' + JSON.stringify(RULES) + ').ABSENT;\n'
        + 'const realGet = reg.get;\n'
        + 'reg.get = (k) => k === ' + JSON.stringify(KEY) + ' ? absent : realGet(k);\n');
    return file;
}

function run(args, preload) {
    return spawnSync(process.execPath, ['-r', preload, BIN, ...args], { cwd: REPO, encoding: 'utf8' });
}

describe('consensus identity absent assertion under compare', function () {
    this.timeout(120000);

    it('exits 1 with and without compare when the identity has an absent gate', function () {
        const preload = absentRowPreload();
        const direct = run(['--assert-no-absent', '--json'], preload);
        assert.strictEqual(direct.status, 1, direct.stdout + direct.stderr);
        assert.deepStrictEqual(JSON.parse(direct.stdout).absent_gates, [KEY]);
        assert.match(direct.stderr, /^ABSENT GATES \(1\):/m);
        assert.ok(direct.stderr.includes(KEY));

        const pin = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'identity-absent-pin-')), 'identity.json');
        const written = run(['--out', pin, '--json'], preload);
        assert.strictEqual(written.status, 0, written.stdout + written.stderr);
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(pin, 'utf8')).absent_gates, [KEY]);

        const compared = run(['--compare', pin, '--assert-no-absent'], preload);
        assert.strictEqual(compared.status, 1, compared.stdout + compared.stderr);
        assert.match(compared.stderr, /^ABSENT GATES \(1\):/m);
        assert.ok(compared.stderr.includes(KEY));
        const control = run(['--compare', pin], preload);
        assert.strictEqual(control.status, 0, control.stdout + control.stderr);
        assert.ok(!control.stderr.includes('ABSENT GATES'));
    });
});
