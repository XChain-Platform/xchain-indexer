/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 ********************************************************************/

'use strict';

// Pin the replay tool's old-ref derivation and harness parity verdicts,
// without a database.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const {
    deriveOldRef, harnessParity, movedDependencies, HARNESS_OVERLAY, GATE,
} = require('../../../bin/verify-batch-limits-replay-equivalence.js');

const REPO = path.resolve(__dirname, '..', '..', '..');
const DEPS = { mariadb: '3.5.5', mathjs: '15.2.0' };
const PICKAXE = ['log', '--reverse', '--format=%H', '-S', GATE, '--', 'src/protocol_changes.js'];

// Run a read-only git command against the repo under test.
function git(args) {
    return execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

// Report whether the repo carries full history, so the live derivation can run.
function hasFullHistory() {
    try { return git(['rev-parse', '--is-shallow-repository']).trim() === 'false'; }
    catch (e) { return false; }
}

// Build a tree holding the harness files and a package.json with `deps`.
function makeTree(root, deps, skip) {
    for (const rel of HARNESS_OVERLAY) {
        if (skip === rel) continue;
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), '// ' + rel + '\n');
    }
    if (deps) fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '1.0.0', dependencies: deps }));
    return root;
}

// Give each test a fresh scratch directory and return a getter for it.
function useScratch() {
    let scratch;
    beforeEach(function () { scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-eq-')); });
    afterEach(function () { fs.rmSync(scratch, { recursive: true, force: true }); });
    return (name) => path.join(scratch, name);
}

describe('bin/verify-batch-limits-replay-equivalence deriveOldRef', function () {
    it('names the parent of the oldest commit that touched the gate', function () {
        const calls = [];
        const fake = (args) => {
            calls.push(args);
            if (args[0] === 'log') return 'aaa111\nbbb222\n';
            if (args[0] === 'rev-parse') return 'parent0\n';
            throw new Error('unexpected ' + args.join(' '));
        };
        assert.strictEqual(deriveOldRef('/repo', fake), 'parent0');
        assert.deepStrictEqual(calls[0], PICKAXE);
        assert.deepStrictEqual(calls[1], ['rev-parse', '--verify', '--quiet', 'aaa111^']);
    });

    it('returns null when history has no introducing commit or no parent', function () {
        assert.strictEqual(deriveOldRef('/repo', () => ''), null);
        assert.strictEqual(deriveOldRef('/repo', () => { throw new Error('not a git repo'); }), null);
        const orphan = (args) => { if (args[0] === 'log') return 'root0\n'; throw new Error('bad revision'); };
        assert.strictEqual(deriveOldRef('/repo', orphan), null);
    });

    it('resolves on this clone to the last commit without the gate', function () {
        if (!hasFullHistory()) this.skip();
        const ref = deriveOldRef(REPO);
        assert.match(ref || '', /^[0-9a-f]{40}$/);
        const intro = git(PICKAXE).split('\n')[0].trim();
        assert.strictEqual(git(['rev-parse', intro + '^']).trim(), ref);
        assert.ok(!git(['show', ref + ':src/protocol_changes.js']).includes(GATE), 'the old ref must predate the gate');
        assert.ok(git(['show', intro + ':src/protocol_changes.js']).includes(GATE), 'its child must introduce the gate');
    });
});

describe('bin/verify-batch-limits-replay-equivalence harnessParity on a matching tree', function () {
    const at = useScratch();

    it('passes when the harness and dependencies are already identical', function () {
        const results = harnessParity(makeTree(at('head'), DEPS), makeTree(at('old'), DEPS));
        assert.strictEqual(results.length, HARNESS_OVERLAY.length + 2);
        assert.deepStrictEqual(results.filter(r => !r.ok), []);
    });

    it('overlays a harness file the old tree lacks', function () {
        const old = makeTree(at('old'), DEPS, HARNESS_OVERLAY[0]);
        assert.ok(harnessParity(makeTree(at('head'), DEPS), old).every(r => r.ok));
        assert.ok(fs.existsSync(path.join(old, HARNESS_OVERLAY[0])));
    });

    it('passes when only non-dependency manifest fields differ', function () {
        const old = makeTree(at('old'), DEPS);
        fs.writeFileSync(path.join(old, 'package.json'), JSON.stringify({ version: '2.7.17', dependencies: DEPS }));
        assert.ok(harnessParity(makeTree(at('head'), DEPS), old).every(r => r.ok));
    });

    it('movedDependencies is empty for equal maps', function () {
        assert.deepStrictEqual(movedDependencies(DEPS, Object.assign({}, DEPS)), []);
    });
});

describe('bin/verify-batch-limits-replay-equivalence harnessParity on a mismatched tree', function () {
    const at = useScratch();

    it('fails loud when a harness file is missing from the working tree', function () {
        const bad = harnessParity(makeTree(at('head'), DEPS, HARNESS_OVERLAY[1]), makeTree(at('old'), DEPS)).filter(r => !r.ok);
        assert.strictEqual(bad.length, 1);
        assert.match(bad[0].label, /present to overlay/);
        assert.match(bad[0].detail, /missing from the working tree/);
    });

    it('fails and names each harness require the old src cannot resolve', function () {
        const head = makeTree(at('head'), DEPS);
        fs.writeFileSync(path.join(head, HARNESS_OVERLAY[0]), "require('./db-connection');\nrequire('../../../src/gone.js');\n");
        const bad = harnessParity(head, makeTree(at('old'), DEPS)).filter(r => !r.ok);
        assert.strictEqual(bad.length, 1);
        assert.match(bad[0].detail, /indexer-launcher\.js -> \.\.\/\.\.\/\.\.\/src\/gone\.js/);
        assert.doesNotMatch(bad[0].detail, /db-connection/);
    });

    it('fails when package.json is missing from the old tree', function () {
        const bad = harnessParity(makeTree(at('head'), DEPS), makeTree(at('old'), null)).filter(r => !r.ok);
        assert.strictEqual(bad.length, 1);
        assert.match(bad[0].detail, /missing from the old tree/);
    });

    it('fails and names each runtime dependency that moved', function () {
        const old = makeTree(at('old'), { mariadb: '3.5.2', mathjs: '15.2.0', ws: '^8.21.0' });
        const bad = harnessParity(makeTree(at('head'), DEPS), old).filter(r => !r.ok);
        assert.strictEqual(bad.length, 1);
        assert.match(bad[0].detail, /mariadb 3\.5\.2 -> 3\.5\.5/);
        assert.match(bad[0].detail, /ws \^8\.21\.0 -> absent/);
    });
});
