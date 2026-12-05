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
 * XChain Indexer - Isolated VM for rollback dry-runs
 *
 ********************************************************************/

'use strict';

const { txEpochStore } = require('../../db/shared.js');

// Copy the main VM configuration so a completed dry-run has the same sandbox and
// metering rules while its work stays out of the block executor's queue.
function createDryRunVm(actions){
    let mainVm = actions.vm;
    let DryRunVm = mainVm && mainVm.constructor;
    if(typeof DryRunVm !== 'function')
        throw new Error('dry-run execution requires an isolated VM constructor');
    return new DryRunVm({
        execution:   mainVm.execution,
        gasSchedule: mainVm.gasSchedule,
        gasCeiling:  mainVm.gasCeiling,
        limits:      Object.assign({}, mainVm.limits)
    });
}

function getDryRunVm(actions){
    if(!actions.dryRunVm) actions.dryRunVm = createDryRunVm(actions);
    return actions.dryRunVm;
}

// Select the isolated worker only inside this Actions instance's non-consensus
// transaction epoch. Block processing and ordinary calls keep the main VM.
function executionVm(actions){
    let context = txEpochStore.getStore();
    if(context && context.owner === actions.indexerDb && context.consensus === false)
        return getDryRunVm(actions);
    return actions.vm;
}

// Detach before shutdown so a later dry-run cannot reuse a worker being killed.
async function discardDryRunVm(actions, expectedVm){
    let vm = actions.dryRunVm;
    if(!vm || (expectedVm && vm !== expectedVm)) return;
    actions.dryRunVm = null;
    if(typeof vm.shutdown === 'function') await vm.shutdown();
}

module.exports = { executionVm, getDryRunVm, discardDryRunVm };
