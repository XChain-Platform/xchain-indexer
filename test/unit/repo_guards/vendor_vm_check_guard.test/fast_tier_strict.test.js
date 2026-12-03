'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CI_FULL = path.join(__dirname, '..', '..', '..', '..', 'bin', 'ci-full.sh');

// Cut the fast_consensus_checks definition out of ci-full.sh so it runs alone.
function fastTierFunction(){
    const text = fs.readFileSync(CI_FULL, 'utf8');
    const match = text.match(/^fast_consensus_checks\(\) \{\n[\s\S]*?\n\}\n/m);
    assert.ok(match, 'ci-full.sh defines fast_consensus_checks');
    return match[0];
}

// Run the fast tier with an npm shim that records each script and the strict flag it saw.
function runFastTier(){
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'indexer-fast-tier-'));
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const shim = path.join(bin, 'npm');
    fs.writeFileSync(shim, '#!/usr/bin/env bash\necho "$2 ${XCHAIN_REQUIRE_SIBLINGS:-unset}"\n');
    fs.chmodSync(shim, 0o755);
    const env = Object.assign({}, process.env, { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
    delete env.XCHAIN_REQUIRE_SIBLINGS;
    return spawnSync('bash', ['-c', `${fastTierFunction()}fast_consensus_checks`], { encoding: 'utf8', env });
}

describe('ci-full fast consensus tier sibling strictness @regression @tier1', function () {
    it('runs the VM drift check with siblings strict', function () {
        const run = runFastTier();
        assert.strictEqual(run.status, 0, run.stderr);
        const lines = run.stdout.trim().split('\n');
        assert.deepStrictEqual(lines.find((line) => line.startsWith('check:vm ')), 'check:vm 1');
    });
});
