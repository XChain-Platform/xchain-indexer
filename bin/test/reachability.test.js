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
 **********************************************************************
 *
 * The reachability sweep and the sibling reference map, driven against the real
 * tree rather than a fixture. The verdicts these two produce decide what the
 * restructure deletes, so the assertions are about files whose status is
 * independently known: src/api.js runs in the container, src/db/index.js is
 * required transitively from it, and a module reached only from its own suite
 * is not.
 *
 * This suite is outside test/ on purpose: every npm test script globs from
 * test/, and the pass pins those scripts' collected titles. Run it directly:
 *
 *   npx mocha --no-config --timeout 120000 bin/test/reachability.test.js
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');

const reach = require('../reachability.js');
const refs  = require('../sibling-reference-map.js');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SIBLINGS_ROOT = path.dirname(REPO_ROOT);
const FULL_SIBLINGS = [
    'xchain-contracts', 'xchain-dashboard', 'xchain-decoder',
    'xchain-documentation', 'xchain-dot-github', 'xchain-e2e-test',
    'xchain-encoder', 'xchain-explorer', 'xchain-hub', 'xchain-node',
    'xchain-regtest-miner', 'xchain-sdk', 'xchain-sync',
    'xchain-utxo-tracker', 'xchain-vm', 'xchain-wallet', 'xchain-websites',
];

function withSiblings(repos, title, test) {
    const missing = repos.filter((repo) => !fs.existsSync(path.join(SIBLINGS_ROOT, repo)));
    if (missing.length) return it.skip(`${title} [skipped: missing ${missing.join(', ')}]`, test);
    return it(title, test);
}

describe('bin/reachability.js', function () {
    this.timeout(120000);

    describe('entry point discovery', () => {
        it('finds the container command and the migrate script as runtime entry points', () => {
            const report = reach.analyse({ siblings: false });
            assert.ok(report.summary.runtimeEntryPoints.includes('src/api.js'),
                'the Dockerfile CMD must be an entry point');
            assert.ok(report.summary.runtimeEntryPoints.includes('src/db/migration/migrate.js'),
                'npm run migrate starts a node process and is a runtime path');
        });

        it('resolves a relative require to the file it loads, extension or not', () => {
            assert.strictEqual(reach.resolveRequire('src/api.js', './utility.js'), 'src/utility.js');
            assert.strictEqual(reach.resolveRequire('src/api.js', './utility'), 'src/utility.js');
            assert.strictEqual(reach.resolveRequire('src/api.js', './db'), 'src/db/index.js',
                'a directory require loads its index.js, which is how every reader reaches the database');
            assert.strictEqual(reach.resolveRequire('src/api.js', './coins'), 'src/coins/index.js');
            assert.strictEqual(reach.resolveRequire('src/api.js', 'mariadb'), null,
                'a package is not a repo-local edge');
        });
    });

    describe('the runtime closure', () => {
        const report = reach.analyse({ siblings: false });

        it('carries a transitively required module, not just the direct ones', () => {
            assert.strictEqual(report.files['src/db/index.js'].reachableFromIndexerRuntime, true);
            assert.strictEqual(report.files['src/actions/send/index.js'].reachableFromIndexerRuntime, true);
        });

        it('carries the database mixins the install loop requires by computed path', () => {
            // Nothing in src/db/index.js names a mixin as a literal, so withdrawing
            // the declared edge drops all three assertions at once and every mixin
            // reads unreferenced across the platform.
            const mixin = report.files['src/db/sends/index.js'];
            assert.deepStrictEqual(mixin.requiredByInRepo, ['src/db/index.js'],
                'a mixin is held by the install loop and by nothing else');
            assert.strictEqual(mixin.reachableFromIndexerRuntime, true,
                'a mixin is on the boot path through the database module');
            const unheld = Object.keys(report.files)
                .filter((f) => f.startsWith('src/db/') && !report.files[f].reachableFromIndexerRuntime);
            // Every exception has a non-runtime owner: the stored-address policy and
            // multipart adapter are isolated test or sibling fixtures; the price SQL
            // is called by the hub's vendored query; and the last two are operator
            // tooling reached from their matching bin commands.
            assert.deepStrictEqual(unheld, [
                'src/db/database/tick_list_policy/same_stored_address.js',
                'src/db/files/multipart_io.js',
                'src/db/price/xchain_price_query_sql.js',
                'src/db/prices/price_v1_mapping_backfill.js',
                'src/db/probes/expiry_scan.js',
            ], 'only the named test, sibling, and tooling DB helpers stay off the runtime path');
        });

        it('applies the declared dynamic edges the static walk cannot see', () => {
            // No literal in the digest names this gate carrier: loadGateValue builds
            // './consensus/gates/<stem>_gate.js' from its SHARED_GATES rows for the
            // function-valued admission names (W5), so withdrawing the declared edge
            // drops the digest from the carrier's holders.
            const gate = report.files['src/consensus/gates/mirror_admission_gate.js'];
            assert.ok(gate.requiredByInRepo.includes('src/consensus_rules_digest.js'),
                'the admission carrier is held by the digest through the computed require; holders: ' + gate.requiredByInRepo.join(', '));
            assert.strictEqual(gate.reachableFromIndexerRuntime, true,
                'a SHARED_GATES carrier is on the boot path through the digest');
            const family = report.files['src/stats/families/address.js'];
            assert.deepStrictEqual(family.requiredByInRepo, ['src/stats/engine.js'],
                'a stats family is held by the engine directory loader and by nothing else');
            assert.strictEqual(family.reachableFromIndexerRuntime, true,
                'a stats family is on the boot path through the engine');
        });

        it('does not count a module reached only from its own suite', () => {
            // The multipart adapter is a module only a suite holds: nothing
            // on the runtime or tooling path requires it.
            const multipart = report.files['src/db/files/multipart_io.js'];
            assert.strictEqual(multipart.reachableFromIndexerRuntime, false);
            assert.strictEqual(multipart.reachableFromTooling, false);
            assert.strictEqual(multipart.testOnly, true);
        });

        it('keeps a module whose only caller is a kept non-runtime file', () => {
            const backfill = report.files['src/db/prices/price_v1_mapping_backfill.js'];
            assert.strictEqual(backfill.reachableFromIndexerRuntime, false);
            assert.deepStrictEqual(backfill.requiredByInRepo, ['bin/backfill-price-v1-mappings.js']);
        });

        it('reaches every gate module W4 and W5 moved into a feature directory from the runtime', () => {
            // The ten logic-bearing activation modules W4 moved beside their callers
            // and the fourteen twins W5 moved to src/consensus/gates/ kept their
            // bodies; a move that broke a require would read here as an unreached
            // module, not as a failing action test somewhere else.
            const moved = Object.keys(report.files).filter((f) => /^src\/.+\/[a-z0-9_]+_gate\.js$/.test(f)
                && f !== 'src/api/auth_gate.js' && f !== 'src/XChainIndexer/train_gate.js');
            assert.strictEqual(moved.length, 26, 'the moved gate module census, found ' + moved.join(', '));
            for (const f of moved) assert.strictEqual(report.files[f].reachableFromIndexerRuntime, true, f + ' is not on the runtime path');
        });
    });

    describe('the cross-repo verdict', () => {
        withSiblings(['xchain-contracts'], 'clears a file another repo keeps a maintained copy of', () => {
            const report = reach.analyse({ siblings: true, siblingsRoot: SIBLINGS_ROOT });
            const price = report.files['src/consensus/xchain_price.js'];
            assert.strictEqual(price.reachableFromIndexerRuntime, false);
            assert.ok(price.twinCopies.length > 0 || price.referencedBySiblings.length > 0,
                'a twinned module is held by the platform even with no runtime path here');
            assert.strictEqual(price.unreferencedAcrossPlatform, false);
        });

        withSiblings(FULL_SIBLINGS, 'condemns only what nothing on the platform holds', () => {
            const report = reach.analyse({ siblings: true, siblingsRoot: SIBLINGS_ROOT });
            const orphans = Object.keys(report.files)
                .filter((f) => report.files[f].unreferencedAcrossPlatform);
            assert.deepStrictEqual(orphans, [
                // Unit-only multipart orchestration helper.
                'src/actions/file_multipart_runner.js',
                // Source-side probe fixture loaded by issue suites.
                'src/actions/issue/distribution_probe.test.js',
                // Boundary helper held only by its gate suite in this platform set.
                'src/consensus/gates/mirror_admission_margin_boundary.js',
                // Vendored query has no sibling caller in the checked-out repo set.
                'src/consensus/xchain_price_query.js',
                // Stored-address policy fixture has no production importer.
                'src/db/database/tick_list_policy/same_stored_address.js',
                // Unit-only database adapter for multipart fixtures.
                'src/db/files/multipart_io.js',
                // Hub mirror source fixture is not imported by a shipped sibling.
                'src/hub/hub_db_sync_mirror_source.test.js',
                // Standalone SQL contract fixture has no shipped sibling caller.
                'src/sql/rollcall_actions.test.js',
            ], 'only the eight individually explained fixtures remain unheld across the full sibling set');

            // NEGATIVE CONTROL, and the reason an empty list above is a result
            // rather than a silence. Every remaining candidate is cleared by the
            // sibling sweep alone, so the same predicate over the same tree must
            // still condemn when that sweep is withheld. Without this half a
            // detector that had stopped computing the flag would read identically.
            const local = reach.analyse({ siblings: false });
            const withheld = Object.keys(local.files)
                .filter((f) => local.files[f].unreferencedAcrossPlatform);
            // Path order, not an arbitrary list: the verdict is keyed by sorted
            // path, so moving a module into a feature directory moves its row.
            assert.deepStrictEqual(withheld, [
                // Unit-only multipart orchestration helper.
                'src/actions/file_multipart_runner.js',
                // Source-side probe fixture loaded by issue suites.
                'src/actions/issue/distribution_probe.test.js',
                // Boundary helper held only by its gate suite.
                'src/consensus/gates/mirror_admission_margin_boundary.js',
                // Hub-owned vendored price calculation.
                'src/consensus/xchain_price.js',
                // Test-only price query paired with the vendored SQL helper.
                'src/consensus/xchain_price_query.js',
                // Stored-address policy fixture held outside this runtime closure.
                'src/db/database/tick_list_policy/same_stored_address.js',
                // Unit-only database adapter for multipart fixtures.
                'src/db/files/multipart_io.js',
                // Standalone hub mirror source fixture.
                'src/hub/hub_db_sync_mirror_source.test.js',
                // Standalone SQL contract fixture.
                'src/sql/rollcall_actions.test.js',
            ], 'the exact individually explained candidates withheld without the sibling sweep');
        });
    });
});

describe('bin/sibling-reference-map.js', function () {
    this.timeout(120000);

    it('reads a literal path segment list and stops at an expression', () => {
        assert.strictEqual(refs.literalJoinTail(" 'coins', 'BTC.js')"), 'coins/BTC.js');
        assert.strictEqual(refs.literalJoinTail(' rel)'), null);
        assert.strictEqual(refs.literalJoinTail(" 'coins', coin + '.js')"), null);
    });

    it('drops the punctuation a prose mention leaves on a path', () => {
        assert.strictEqual(refs.trimPath('src/utility.js'), 'src/utility.js');
        assert.strictEqual(refs.trimPath("src/utility.js'"), 'src/utility.js');
        assert.strictEqual(refs.trimPath('src/utility.js).'), 'src/utility.js');
    });

    it('resolves a reference written without its extension', () => {
        assert.strictEqual(refs.resolveInRepo('src/hub/hub_db_sync'), 'src/hub/hub_db_sync.js');
        assert.strictEqual(refs.resolveInRepo('src/does_not_exist.js'), null);
    });

    withSiblings(FULL_SIBLINGS, 'finds the load sites a sibling suite uses to reach into this repo', () => {
        const map = refs.buildReferenceMap(SIBLINGS_ROOT);
        assert.ok(map.siblingRepos.length >= 5, 'the sweep must see the sibling checkouts');
        assert.ok(!map.siblingRepos.includes('xchain-indexer'), 'a repo is not its own sibling');
        const utility = map.paths['src/utility.js'];
        assert.ok(utility, 'src/utility.js is required by name from sibling suites');
        assert.ok(utility.referrers.some((r) => r.kind === 'require'),
            'at least one sibling loads it rather than merely naming it');
    });
});
