/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../consensus/gate_registry.js');
const crypto = require('crypto');
const { executionVm, quoteDryRunVm, assertQuoteActive } =
    require('./actions_class/dry_run_vm.js');
const { RELEASE_CONTRACT_GAS } = require('./execute/native_metered_gas.js');

const CONTRACT_LOAD_BUDGET_GATE =
    'vm_native_depth_activation.VM_NATIVE_DEPTH_ACTIVATION';
const DEPLOY_LOAD_GAS_CEILING = RELEASE_CONTRACT_GAS;
const QUOTE_LOAD_CACHE_MAX = 64;

function contractLoadBudgetActive(config, blockIndex){
    return gateRegistry.activeAt(CONTRACT_LOAD_BUDGET_GATE,
        config['NETWORK'], config['COIN'], Number(blockIndex), null);
}

function unavailableFault(label){
    let error = new Error(label + ' VM executor unavailable');
    error.code = 'EXECUTOR_UNAVAILABLE';
    return error;
}

function loadOptions(data, code, gasCeiling, contractIndex){
    let index = contractIndex == null ? data['ACTION_INDEX'] : contractIndex;
    return {
        code,
        method: '__manifest__',
        readManifest: true,
        network: this.config['NETWORK'],
        contractAddress: 'C:' + this.config['CHAIN'] + ':' + index,
        contractIndex: Number(index),
        blockContext: {
            height: data['BLOCK_INDEX'],
            timestamp: data['BLOCK_TIME'],
        },
        gasCeiling,
    };
}

async function probeContractLoad(actions, config, data, code, gasCeiling, contractIndex, label){
    if(!actions || !actions.vm)
        throw unavailableFault(label || 'contract load probe');
    return await executionVm(actions).execute(
        loadOptions.call({ config }, data, code, gasCeiling, contractIndex));
}

function exceededLoadBudget(result){
    return !!(result && result.success === false &&
        /^out_of_gas:/.test(String(result.error || '')));
}

function deployLoadError(result){
    return exceededLoadBudget(result)
        ? 'invalid: CODE_ENCODING (contract needs more than ' +
            DEPLOY_LOAD_GAS_CEILING + ' gas to load)'
        : null;
}

async function checkDeployLoadBudget(deploy, run){
    if(run.error || run.heldVerdict ||
       !contractLoadBudgetActive(deploy.config, run.data['BLOCK_INDEX']))
        return;
    let result = await probeContractLoad(deploy.actions, deploy.config, run.data,
        run.code, DEPLOY_LOAD_GAS_CEILING, run.data['ACTION_INDEX'], 'deploy');
    run.error = deployLoadError(result);
}

async function quotedDeployLoadError(actions, code, blockIndex, blockTime, cancellation){
    if(!contractLoadBudgetActive(actions.config, blockIndex)) return null;
    assertQuoteActive(cancellation);
    if(!actions._contractLoadQuoteCache) actions._contractLoadQuoteCache = new Map();
    let cache = actions._contractLoadQuoteCache;
    let cacheKey = [
        crypto.createHash('sha256').update(code).digest('hex'),
        DEPLOY_LOAD_GAS_CEILING,
        CONTRACT_LOAD_BUDGET_GATE,
        actions.config['NETWORK'],
        actions.config['COIN'],
        Number(blockIndex),
        blockTime == null ? 0 : Number(blockTime),
    ].join(':');
    if(cache.has(cacheKey)) return cache.get(cacheKey);
    let data = {
        ACTION_INDEX: 0,
        BLOCK_INDEX: blockIndex,
        BLOCK_TIME: blockTime == null ? 0 : blockTime,
    };
    let result;
    try {
        assertQuoteActive(cancellation);
        result = await quoteDryRunVm(actions, cancellation).execute(
            loadOptions.call({ config: actions.config }, data, code,
                DEPLOY_LOAD_GAS_CEILING, 0));
        assertQuoteActive(cancellation);
    } catch(e){
        let fault = new Error('deploy quote dry-run VM unavailable: ' +
            ((e && e.message) ? e.message : e));
        fault.code = 'QUOTE_VM_UNAVAILABLE';
        throw fault;
    }
    let error = deployLoadError(result);
    assertQuoteActive(cancellation);
    cache.set(cacheKey, error);
    if(cache.size > QUOTE_LOAD_CACHE_MAX)
        cache.delete(cache.keys().next().value);
    return error;
}

async function controllerLoadError(handler, data, contractInfo){
    if(!contractLoadBudgetActive(handler.config, data['BLOCK_INDEX'])) return null;
    let gasCeiling = handler.util.resolveGuardGasCeiling(handler.config);
    let contractIndex = contractInfo.action_index == null
        ? data['CONTROLLER'] : contractInfo.action_index;
    let result = await probeContractLoad(handler.actions, handler.config, data,
        contractInfo.code || '', gasCeiling, contractIndex, 'controller bind');
    return exceededLoadBudget(result)
        ? 'invalid: CONTROLLER (contract needs more than ' + gasCeiling + ' gas to load)'
        : null;
}

module.exports = {
    CONTRACT_LOAD_BUDGET_GATE,
    DEPLOY_LOAD_GAS_CEILING,
    contractLoadBudgetActive,
    probeContractLoad,
    exceededLoadBudget,
    checkDeployLoadBudget,
    quotedDeployLoadError,
    controllerLoadError,
};
