/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../consensus/gate_registry');

const EXECUTE_NATIVE_METERED_GAS_KEY =
    'execute_native_metered_gas_activation.EXECUTE_NATIVE_METERED_GAS_ACTIVATION';
const MAX_CONTRACT_GAS = 1000000;
const RELEASE_CONTRACT_GAS = 250000;
const RELEASE_CONTRACT_GAS_KEY =
    'vm_native_depth_activation.VM_NATIVE_DEPTH_ACTIVATION';
const CONSTRUCTOR_BUDGET_GATE =
    'vm_allocation_meter_activation.VM_ALLOCATION_METER_ACTIVATION';

function executeNativeMeteredGasActive(holder, blockIndex){
    return gateRegistry.activeAt(EXECUTE_NATIVE_METERED_GAS_KEY,
        holder.config['NETWORK'], holder.config['COIN'], Number(blockIndex), null);
}

function contractGasCeilingAt(config, blockIndex){
    return gateRegistry.activeAt(RELEASE_CONTRACT_GAS_KEY, config['NETWORK'], config['COIN'],
        Number(blockIndex), null) ? RELEASE_CONTRACT_GAS : MAX_CONTRACT_GAS;
}

function constructorBudgetActive(holder, blockIndex){
    return gateRegistry.activeAt(CONSTRUCTOR_BUDGET_GATE,
        holder.config['NETWORK'], holder.config['COIN'], Number(blockIndex), null);
}

function boundedConstructorGas(value, ceiling){
    let gas = Number(value);
    if(!Number.isFinite(gas) || gas <= 0) return 0;
    return Math.min(Math.floor(gas), ceiling);
}

// The quote and execution paths share this normalization so GAS_LIMIT names
// exactly the constructor budget selected on the wire.
function constructorQuoteAmounts(util, options){
    let leastGas = Math.max(0, Number(options.leastGas) || 0);
    let ceilingGas = Math.max(0, Math.floor(Number(options.ceilingGas) || 0));
    let chosenGas = boundedConstructorGas(options.chosenGas, ceilingGas);
    let amount = gas => util.bcstr(util.bcmul(gas, options.gasPrice, 8));
    return {
        leastGasCost: leastGas,
        leastXchainFee: amount(leastGas),
        constructorGasLimit: chosenGas,
        constructorLimitGasCost: leastGas + chosenGas,
        constructorLimitXchainFee: amount(leastGas + chosenGas),
        constructorGasCeiling: ceilingGas,
        constructorCeilingGasCost: leastGas + ceilingGas,
        constructorCeilingXchainFee: amount(leastGas + ceilingGas),
    };
}

function constructorBalanceAmount(balances, tickId){
    if(!balances || tickId === null || tickId === undefined) return '0';
    return Object.prototype.hasOwnProperty.call(balances, tickId) ? balances[tickId] : '0';
}

// Source gas is inside the VM ceiling, while constructorGas is only the funded
// work above base and source. The wire limit and protocol ceiling both cap it.
function paidConstructorBudget(options){
    let { util } = options;
    let ceilingGas = Math.max(0, Math.floor(Number(options.ceilingGas) || 0));
    let selectedGas = options.selectedGas === null || options.selectedGas === undefined
        ? ceilingGas : boundedConstructorGas(options.selectedGas, ceilingGas);
    let sourceGas = Math.max(0, Math.floor(Number(options.sourceGas) || 0));
    if(!util.bcgt(options.gasPrice, 0))
        return { constructorGas: selectedGas, vmGasCeiling: sourceGas + selectedGas };

    let paidGas = 0;
    if(Number(options.feePaymentMode) === 1){
        let payment = options.nativePayment;
        if(payment && util.bcgt(payment.minAcceptableAmount, 0)){
            paidGas = Number(util.bcmuldivfloor(
                payment.nativeCoinAmount || 0,
                Math.max(0, Number(options.leastGas) || 0),
                payment.minAcceptableAmount, 0));
            paidGas = Math.max(0, paidGas - Math.max(0, Number(options.leastGas) || 0));
            if(options.sourcePrepaid === false)
                paidGas = Math.max(0, paidGas - sourceGas);
        }
    } else {
        paidGas = Number(util.bcfloor(util.bcdiv(
            constructorBalanceAmount(options.balances, options.tickId), options.gasPrice, 18)));
        if(options.sourcePrepaid === false)
            paidGas = Math.max(0, paidGas - sourceGas);
    }
    let constructorGas = Math.min(selectedGas, Math.max(0, Math.floor(paidGas) || 0));
    return { constructorGas, vmGasCeiling: sourceGas + constructorGas };
}

module.exports = {
    executeNativeMeteredGasActive,
    contractGasCeilingAt,
    CONSTRUCTOR_BUDGET_GATE,
    constructorBudgetActive,
    constructorQuoteAmounts,
    paidConstructorBudget,
    MAX_CONTRACT_GAS,
    RELEASE_CONTRACT_GAS,
};
