// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const dryRunVm = require('../../../../src/actions/actions_class/dry_run_vm.js');
const { txEpochStore } = require('../../../../src/db/shared.js');

class FakeVm {
    constructor(options){
        this.options = options;
        this.execution = options.execution;
        this.gasSchedule = options.gasSchedule;
        this.gasCeiling = options.gasCeiling;
        this.limits = options.limits;
        this.shutdownCalls = 0;
    }

    async shutdown(){ this.shutdownCalls++; }
}

function fixture(){
    let indexerDb = {};
    let vm = new FakeVm({
        execution: 'subprocess',
        gasSchedule: { EXECUTE: 5 },
        gasCeiling: 1000000,
        limits: { maxCpuTimeMs: 30000 }
    });
    return { actions: { indexerDb, vm, dryRunVm: null }, indexerDb, vm };
}

describe('isolated rollback dry-run VM', function(){
    it('selects it only for the owning non-consensus epoch and reuses it while healthy', function(){
        let { actions, indexerDb, vm } = fixture();
        assert.strictEqual(dryRunVm.executionVm(actions), vm);
        assert.strictEqual(txEpochStore.run(
            { owner: indexerDb, epoch: 1, consensus: true },
            () => dryRunVm.executionVm(actions)), vm);
        assert.strictEqual(txEpochStore.run(
            { owner: {}, epoch: 1, consensus: false },
            () => dryRunVm.executionVm(actions)), vm);

        let isolated = txEpochStore.run(
            { owner: indexerDb, epoch: 1, consensus: false },
            () => dryRunVm.executionVm(actions));
        assert.notStrictEqual(isolated, vm);
        assert.strictEqual(isolated.options.execution, vm.execution);
        assert.deepStrictEqual(isolated.options.gasSchedule, vm.gasSchedule);
        assert.deepStrictEqual(isolated.options.limits, vm.limits);
        assert.strictEqual(txEpochStore.run(
            { owner: indexerDb, epoch: 2, consensus: false },
            () => dryRunVm.executionVm(actions)), isolated);
    });

    it('detaches a discarded worker and creates a fresh one for the next dry-run', async function(){
        let { actions, indexerDb } = fixture();
        let first = txEpochStore.run(
            { owner: indexerDb, epoch: 1, consensus: false },
            () => dryRunVm.executionVm(actions));
        await dryRunVm.discardDryRunVm(actions, first);
        assert.strictEqual(first.shutdownCalls, 1);
        assert.strictEqual(actions.dryRunVm, null);

        let second = txEpochStore.run(
            { owner: indexerDb, epoch: 2, consensus: false },
            () => dryRunVm.executionVm(actions));
        assert.notStrictEqual(second, first);
    });

    it('does not let a cancelled dry-run continuation create a replacement worker', async function(){
        let { actions, indexerDb } = fixture();
        let cancellation = dryRunVm.quoteCancellationMark();
        const context = {
            owner: indexerDb, epoch: 1, consensus: false,
            quoteCancellation: cancellation,
        };
        let first = txEpochStore.run(context, () => dryRunVm.executionVm(actions));
        dryRunVm.cancelQuote(cancellation);
        await dryRunVm.discardDryRunVm(actions, cancellation.vm);

        assert.throws(
            () => txEpochStore.run(context, () => dryRunVm.executionVm(actions)),
            (error) => error && error.code === 'QUOTE_CANCELLED');
        assert.strictEqual(actions.dryRunVm, null);
        assert.strictEqual(first.shutdownCalls, 1);
    });

    it('routes every contract executor entry point through the selector', function(){
        const sources = [
            'actions/execute/run_vm.js',
            'actions/execute/controller_guard.js',
            'actions/deploy/constructor_run.js',
            'actions/deploy/manifest.js',
            'actions/contract_load_budget.js'
        ];
        for(let source of sources){
            let text = fs.readFileSync(path.resolve(__dirname, '../../../../src', source), 'utf8');
            assert.match(text, /executionVm\(/, source + ' must select the dry-run executor');
            assert.doesNotMatch(text, /actions\.vm\.(?:execute|readManifest)\(/,
                source + ' must not enter the block executor directly');
        }
        let actionsLoader = fs.readFileSync(
            path.resolve(__dirname, '../../../../src/actions/index.js'), 'utf8');
        assert.match(actionsLoader, /discardDryRunVm\(this\)/,
            'Actions shutdown must stop the persistent dry-run worker');
    });
});
