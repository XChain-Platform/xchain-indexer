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
    parseArgs, chooseMode, selectPairing, gateStateChecks, oldWitnessChecks, partitionWitnessChecks,
    CORPUS_ADDRESSES,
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

// The pre-gate witness labels in run order, pinned so the pre-gate output stays as it was.
const PRE_GATE_LABELS = [
    'shape 1 (parent + 50 children): OLD rejects the whole batch on the per-action limit',
    'shape 2 (251 commands): OLD has no cap and runs the batch',
    'shape 3 (250 commands): OLD runs it',
    'shape 4 (two undotted ISSUEs): rejected on OLD too (pre-existing rule)',
    'shape 5 (caret-dot ISSUE): OLD does NOT know the caret-dot rejection',
    'shape 6 (parentless dotted ISSUE): OLD interned the tick for free',
    'shape 7 (gasless single-ISSUE batch): OLD has no aggregate pre-check',
    'shape 8 (two dispensers, one payment): OLD fills BOTH off the same 1 BETA',
    'shape 9 (overpaid dispenser): OLD records the WHOLE payment as get_amount',
    "shape 10 (one ORDER's native fee, three ORDERs): OLD validates ALL THREE off one output",
    'shape 10 really ran on the NATIVE fee lane (payment_mode 1), not the XCHAIN fallback',
    "shape 11 (three ORDERs' worth): all three valid on OLD (the not-everything-rejects control)",
    'shape 12 (one oracle fee, two opens on that oracle): OLD validates BOTH off one output',
    "shape 12: the UNPAID oracle's open is rejected for a missing output, on OLD too",
    "shape 13 (two opens' worth): both valid on OLD (the not-everything-rejects control)",
];
// The checks that hold whichever side of the gate OLD sits on.
const SIDE_AGNOSTIC = [PRE_GATE_LABELS[2], PRE_GATE_LABELS[3], PRE_GATE_LABELS[11], PRE_GATE_LABELS[13], PRE_GATE_LABELS[14]];

const MISSING_ORACLE = 'invalid: ORACLE_ADDRESS (missing oracle fee output)';

// Build a witness set the way witnesses() shapes one, from per-shape verdicts.
function witnessSet(v) {
    const { A3, A5, ORACLE_B } = CORPUS_ADDRESSES;
    return {
        batchVerdicts: v.batches, caretDot: v.caretDot, internedOrphan: v.interned,
        dispensesAt: (addr) => (addr === A3 ? v.pair : addr === A5 ? v.overpaid : []),
        ordersOneFee: v.oneFee, ordersThreeFee: v.threeFee,
        oracleOneFee: [{ status: 'valid' }, { status: v.secondOracle }, { status: MISSING_ORACLE, oracle: ORACLE_B }],
        oracleTwoFee: [{ status: 'valid' }, { status: 'valid' }],
    };
}

// What a tree that predates the gate commits for the corpus.
const PRE_GATE = witnessSet({
    batches: ['invalid: ISSUE (limit)', 'valid', 'valid', 'invalid: ISSUE (limit)', 'valid'],
    caretDot: ['valid'], interned: true,
    pair: [{ give: '10' }, { give: '10' }], overpaid: [{ get: '5' }],
    oneFee: [1, 2, 3].map(() => ({ status: 'valid', mode: 1 })),
    threeFee: [1, 2, 3].map(() => ({ status: 'valid', mode: 1 })),
    secondOracle: 'valid',
});

// What a tree that already carries the gate commits for the corpus.
const GATED = witnessSet({
    batches: ['valid', 'invalid: COMMAND (limit)', 'valid', 'invalid: ISSUE (limit)', 'invalid: GAS (insufficient)'],
    caretDot: ['invalid: TICK (caret dot)'], interned: false,
    pair: [{ give: '10' }, { give: '0' }], overpaid: [{ get: '2' }],
    oneFee: [{ status: 'valid', mode: 1 }, { status: 'invalid: fee output has zero value', mode: null },
        { status: 'invalid: fee output has zero value', mode: null }],
    threeFee: [1, 2, 3].map(() => ({ status: 'valid', mode: 1 })),
    secondOracle: 'invalid: ORACLE_ADDRESS (insufficient oracle fee, paid 0.00000000, expected 0.50000000)',
});

// Build the per-side gate reports, with OLD's report supplied by the caller.
function gateReports(old) {
    const off = { registered: true, mainnet_time: 9999999999, testnet_time: 9999999999, regtest_time: 9999999999 };
    const on = { registered: true, mainnet_time: 9999999999, testnet_time: 0, regtest_time: 0 };
    return { OLD: { blocks: 18, gate: old }, OFF: { blocks: 18, gate: off }, ON: { blocks: 18, gate: on } };
}

describe('bin/verify-batch-limits-replay-equivalence mode choice', function () {
    it('picks pre-gate when the OLD side does not register the gate', function () {
        assert.strictEqual(chooseMode({ registered: false }), 'pre-gate');
        assert.strictEqual(chooseMode({ registered: false }, 'auto'), 'pre-gate');
    });

    it('picks near-ref when the OLD side already registers the gate', function () {
        assert.strictEqual(chooseMode({ registered: true, regtest_time: 0 }, 'auto'), 'near-ref');
    });

    it('honours a forced mode in either direction and refuses an unknown one', function () {
        assert.strictEqual(chooseMode({ registered: true }, 'pre-gate'), 'pre-gate');
        assert.strictEqual(chooseMode({ registered: false }, 'near-ref'), 'near-ref');
        assert.throws(() => chooseMode({ registered: false }, 'sideways'), /unknown mode/);
    });

    it('parses --mode and defaults it to auto', function () {
        assert.strictEqual(parseArgs([]).mode, 'auto');
        assert.strictEqual(parseArgs(['--mode', 'near-ref', '--old-ref', 'abc']).mode, 'near-ref');
        assert.strictEqual(parseArgs(['--mode', 'near-ref', '--old-ref', 'abc']).oldRef, 'abc');
    });
});

describe('bin/verify-batch-limits-replay-equivalence pairing selection', function () {
    it('pairs OLD with OFF and controls with ON before the gate, with the labels it always printed', function () {
        const p = selectPairing('pre-gate');
        assert.strictEqual(p.baseline, 'OFF');
        assert.strictEqual(p.control, 'ON');
        assert.strictEqual(p.a7Title, 'A7: OLD vs HEAD-with-the-flag-unarmed');
        assert.strictEqual(p.controlTitle, 'N2 negative control: the SAME comparator against the flag ON');
        assert.strictEqual(p.controlMoves, 'flipping the gate ON moves committed state (so a pass above is not vacuous)');
        assert.deepStrictEqual(p.sideLabels, { OFF: 'HEAD, flag UNARMED', ON: 'HEAD, flag genesis-active (control)' });
    });

    it('pairs OLD with ON and controls with OFF on a near ref', function () {
        const p = selectPairing('near-ref');
        assert.strictEqual(p.baseline, 'ON');
        assert.strictEqual(p.control, 'OFF');
        assert.match(p.a7Title, /genesis-active/);
        assert.match(p.controlTitle, /UNARMED/);
        assert.match(p.sideLabels.OFF, /\(control\)$/);
        assert.doesNotMatch(p.sideLabels.ON, /control/);
    });

    it('never pairs a side with itself or uses OLD as a baseline or control', function () {
        for (const mode of ['pre-gate', 'near-ref']) {
            const p = selectPairing(mode);
            assert.notStrictEqual(p.baseline, p.control);
            assert.notStrictEqual(p.baseline, 'OLD');
            assert.notStrictEqual(p.control, 'OLD');
        }
    });
});

describe('bin/verify-batch-limits-replay-equivalence gate state per mode', function () {
    it('pre-gate passes only when OLD does not know the gate', function () {
        assert.ok(gateStateChecks(gateReports({ registered: false }), 'pre-gate').every(r => r.ok));
        const bad = gateStateChecks(gateReports({ registered: true, regtest_time: 0 }), 'pre-gate').filter(r => !r.ok);
        assert.deepStrictEqual(bad.map(r => r.label), ['OLD does not know ' + GATE + ' at all']);
    });

    it('near-ref passes only when OLD registers the gate at the instant ON does', function () {
        const ok = gateStateChecks(gateReports({ registered: true, mainnet_time: 9999999999, regtest_time: 0 }), 'near-ref');
        assert.ok(ok.every(r => r.ok));
        assert.ok(!gateStateChecks(gateReports({ registered: false }), 'near-ref').every(r => r.ok));
        assert.ok(!gateStateChecks(gateReports({ registered: true, regtest_time: 5 }), 'near-ref').every(r => r.ok));
    });
});

describe('bin/verify-batch-limits-replay-equivalence OLD witnesses per mode', function () {
    it('keeps the pre-gate witness labels and their order', function () {
        assert.deepStrictEqual(oldWitnessChecks(PRE_GATE).map(c => c.label), PRE_GATE_LABELS);
    });

    it('passes every witness on a pre-gate OLD and skips none before the gate', function () {
        const checks = oldWitnessChecks(PRE_GATE);
        assert.deepStrictEqual(checks.filter(c => !c.ok).map(c => c.label), []);
        const { live, skipped } = partitionWitnessChecks('pre-gate', checks);
        assert.strictEqual(live.length, PRE_GATE_LABELS.length);
        assert.deepStrictEqual(skipped, []);
    });

    it('skips exactly the pre-gate-only witnesses on a near ref and keeps the rest live', function () {
        const { live, skipped } = partitionWitnessChecks('near-ref', oldWitnessChecks(GATED));
        assert.deepStrictEqual(live.map(c => c.label), SIDE_AGNOSTIC);
        assert.deepStrictEqual(skipped.map(c => c.label), PRE_GATE_LABELS.filter(l => !SIDE_AGNOSTIC.includes(l)));
    });

    it('a gate-aware OLD passes every live check and fails every skipped one', function () {
        const { live, skipped } = partitionWitnessChecks('near-ref', oldWitnessChecks(GATED));
        assert.ok(live.every(c => c.ok));
        assert.deepStrictEqual(skipped.filter(c => c.ok).map(c => c.label), []);
    });
});
