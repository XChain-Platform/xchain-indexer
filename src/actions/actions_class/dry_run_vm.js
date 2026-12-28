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

function quoteCancellationMark(){
    return { cancelled: false, vm: null };
}

function cancelQuote(mark){
    if(mark) mark.cancelled = true;
}

function assertQuoteActive(mark){
    if(!mark || !mark.cancelled) return;
    let error = new Error('fee quote cancelled');
    error.code = 'QUOTE_CANCELLED';
    throw error;
}

function quoteDryRunVm(actions, mark){
    assertQuoteActive(mark);
    let vm = getDryRunVm(actions);
    if(mark) mark.vm = vm;
    return vm;
}

// Select the isolated worker only inside this Actions instance's non-consensus
// transaction epoch. Block processing and ordinary calls keep the main VM.
function executionVm(actions){
    let context = txEpochStore.getStore();
    if(context && context.owner === actions.indexerDb && context.consensus === false)
        return quoteDryRunVm(actions, context.quoteCancellation);
    return actions.vm;
}

// Detach before shutdown so a later dry-run cannot reuse a worker being killed.
async function discardDryRunVm(actions, expectedVm){
    let vm = actions.dryRunVm;
    if(!vm || (arguments.length > 1 && vm !== expectedVm)) return;
    actions.dryRunVm = null;
    if(typeof vm.shutdown === 'function') await vm.shutdown();
}

module.exports = {
    executionVm, getDryRunVm, discardDryRunVm,
    quoteCancellationMark, cancelQuote, assertQuoteActive, quoteDryRunVm,
};
