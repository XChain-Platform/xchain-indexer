/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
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
 * XChain Platform - DEPLOY: the base gas fee
 *
 * Prices the deployment, validates how it is paid (native coin output or
 * the configured GAS token balance), and debits it in memory, including the
 * deferred deployment's constructor reserve. A part of actions/deploy/index.js,
 * run by runDeployment before the VM gates after chunk-group activation.
 * The ledger debit itself is written by settle.js, from the final fee.
 *
 ********************************************************************/

const { GAS_CEILING } = require('./constants.js');
const gateRegistry = require('../../consensus/gate_registry.js');
const contractWork = require('../../consensus/contract_work_limit.js');
const xchainFeeLane = require('../../consensus/xchain_fee_lane.js');
const contractCoinFee = require('../../consensus/contract_coin_fee.js');
const { contractGasCeilingAt, constructorBudgetActive } =
    require('../execute/native_metered_gas.js');
const { constructorRuns } = require('./constructor_run.js');
const { DEFERRED_NATIVE_CONSTRUCTOR_STATUS } = require('./constants.js');

const DEPLOY_SOURCE_PRICE_GATE =
    'vm_allocation_meter_activation.VM_ALLOCATION_METER_ACTIVATION';

// Source gas is known before VM admission and is part of the static native-fee quote. The VM
// reports the same value later for settlement, but native payment has already been validated by
// then, so include it in that up-front check without adding it to run.gasCost a second time.
function upfrontSourceGas(deploy, run){
    if(run.error || run.heldVerdict || run.skipBaseFee)
        return 0;
    if(!gateRegistry.activeAt(DEPLOY_SOURCE_PRICE_GATE, deploy.config['NETWORK'],
        deploy.config['COIN'], Number(run.data['BLOCK_INDEX']), null))
        return 0;
    return require('xchain-vm/src/metering/source_price.js').sourceGas(run.code);
}

/**
 * Price the deployment and read the source's gas-tick balances.
 *
 * @param {Deploy} deploy  the DEPLOY handler (config, util, indexerDb)
 * @param {object} run     the deployment's run state (mutated: gasCost, fee, gas, tokenInfo, balances)
 */
async function priceDeployment(deploy, run){
    let data = run.data;

    /*****************************************************************
     * Gas Fee Calculation
     ****************************************************************/

    // The GAS token decides which fee lanes are open, so it is read before the mode is detected
    let gas = run.gas = deploy.config['GAS'];
    run.tokenInfo = await deploy.indexerDb.getTokenInfo(gas, data['BLOCK_INDEX'], data['ACTION_INDEX'], { supply: false });
    xchainFeeLane.noteFeeToken(deploy.config, data, run.tokenInfo);

    let schedule = deploy.config['GAS_SCHEDULE'];
    let codeBytes = Buffer.byteLength(run.code, 'utf8');
    run.gasCost = deploy.util.vmGasCost(schedule, run.isChunked ? 'DEPLOY_CHUNKED' : 'DEPLOY_INLINE', codeBytes);
    // Only GAS payers owe decoded bytes. Native groups keep the same base fee
    // whether the final carrier confirms before or after the assembler.
    let nativePayer = Number(run.paidFeePaymentMode) === 1;
    if(run.hardenChunkGroup && run.isChunked && !run.error && !run.skipBaseFee){
        run.detectedFeePaymentMode = deploy.util.detectFeePaymentMode(data, deploy.decoderDb, data['TX_OUTPUTS']);
        nativePayer = run.detectedFeePaymentMode === 'native';
    }
    run.chunkByteGas = run.hardenChunkGroup && run.isChunked && !run.error &&
        !nativePayer
        ? deploy.util.vmGasCost(schedule, 'DEPLOY_CARRIER', codeBytes) : 0;
    run.chunkByteFee = deploy.util.bcmul(run.chunkByteGas, deploy.config['GAS_PRICE'], 8);
    run.gasCost += run.chunkByteGas;
    run.upfrontSourceGas = upfrontSourceGas(deploy, run);
    run.fee = deploy.util.bcmul(run.gasCost + run.upfrontSourceGas, deploy.config['GAS_PRICE'], 8);

    // Get source address balances
    run.balances = await deploy.indexerDb.getAddressBalances(data['SOURCE'], null, data['BLOCK_INDEX'], data['ACTION_INDEX']);

    // Debits this SAME action already owes. getAddressBalances bounds at
    // action_index < this action, so a debit incurred at this index (the completing
    // carrier's own gas fee) is invisible to it: apply it here or every check below reads a
    // balance the source no longer has.
    if(run.tokenInfo){
        for(let [debitTick, debitAmount, debitAddress] of run.pendingDebits){
            if(debitAddress === data['SOURCE'] && String(debitTick) === String(gas))
                run.balances = deploy.util.debitBalances(run.balances, run.tokenInfo['TICK_ID'], debitAmount);
        }
    }
}

/**
 * Validate the base-fee payment and settle which mode pays the deployment.
 *
 * @param {Deploy} deploy  the DEPLOY handler (util, indexerDb, decoderDb)
 * @param {object} run     the deployment's run state (mutated: error, feePaymentMode;
 *                         the native-fee fields on run.data when a native output pays)
 */
async function validateFeePayment(deploy, run){
    let data = run.data;
    let fee = run.fee;
    let tokenInfo = run.tokenInfo;

    // Validate gas fee payment: native coin or XCHAIN balance. A deferred deployment does
    // not re-detect the mode:
    // the base fee was validated and paid at the assembler, in the mode THAT transaction's
    // outputs decided, and the mode governs whether constructor gas is debited below.
    run.feePaymentMode = run.paidFeePaymentMode === null ? 2 : Number(run.paidFeePaymentMode); // default: xchain balance
    // Verify the deployer can pay the gas fee, either in native coin or the configured GAS token
    if(!run.error && !run.skipBaseFee && contractCoinFee.chargeable(deploy.config, data, tokenInfo) && deploy.util.bcgt(fee, 0)){
        let pmMode = run.detectedFeePaymentMode || deploy.util.detectFeePaymentMode(data, deploy.decoderDb, data['TX_OUTPUTS']);
        if(pmMode === 'native'){
            let tempFees = { AMOUNT: fee };
            // A shared BATCH output reserves at most this DEPLOY's selected wire limit,
            // so a command cannot consume more native coin than its chosen-limit quote.
            // Admission still checks only AMOUNT, so a base-and-source-only payment
            // reaches the VM and fails there with the ordinary out-of-gas verdict.
            if(constructorBudgetActive(deploy, data['BLOCK_INDEX'])){
                let ceiling = contractGasCeilingAt(deploy.config, data['BLOCK_INDEX']);
                let chosen = Math.min(ceiling,
                    Math.max(0, Math.floor(Number(run.gasLimit) || 0)));
                let chosenFee = deploy.util.bcmul(chosen,
                    deploy.config['GAS_PRICE'], 8);
                tempFees.NATIVE_FEE_BUDGET_AMOUNT = deploy.util.bcadd(fee, chosenFee, 8);
            }
            let validation = await deploy.util.validateNativeCoinFee(data, tempFees, deploy.indexerDb, data['TX_OUTPUTS']);
            if(!validation.valid){
                run.error = 'invalid: ' + (validation.error || 'native coin fee validation failed');
            } else {
                run.feePaymentMode = 1;
                data['NATIVE_COIN_AMOUNT'] = validation.nativeCoinAmount;
                data['NATIVE_COIN']        = validation.nativeCoin;
                data['ORACLE_ROUND']       = validation.oracleRound;
                run.nativeFeePayment       = validation;
            }
        } else if(pmMode === 'rejected' || !tokenInfo){
            run.error = 'invalid: insufficient fee (native coin output required)';
        } else {
            if(!deploy.util.hasBalance(run.balances, tokenInfo['TICK_ID'], fee))
                run.error = 'invalid: insufficient funds (GAS)';
        }
    }

    // XCHAIN mode buys a deterministic constructor budget from the balance
    // visible before this action. Base and decoded-byte gas consume that budget
    // first; nested calls reserve from the remaining constructor ceiling.
    if(!run.error && run.feePaymentMode === 2 && run.tokenInfo &&
       contractWork.active(deploy.config, data)){
        let held = run.balances[run.tokenInfo['TICK_ID']] || 0;
        let bought = contractWork.gasBought(deploy.util, held,
            deploy.config['GAS_PRICE'], Number.MAX_SAFE_INTEGER);
        let prepaidHere = run.skipBaseFee ? run.chunkByteGas : run.gasCost;
        run.paidGasCeiling = Math.max(0, bought - prepaidHere);
    }
}

/**
 * Debit the base fee in memory, or check a deferred deployment's constructor reserve.
 *
 * @param {Deploy} deploy  the DEPLOY handler (config, util)
 * @param {object} run     the deployment's run state (mutated: balances, error)
 */
function debitBaseFee(deploy, run){
    // Immediate XCHAIN deployments debit their full fee here. A deferred deployment's
    // base was already paid at its assembler; only its byte supplement remains below.
    if(!run.error && !run.skipBaseFee && run.tokenInfo && run.feePaymentMode === 2)
        run.balances = deploy.util.debitBalances(run.balances, run.tokenInfo['TICK_ID'], run.fee);

    // This is the one divergence from an inline deploy, and it exists only because A and C are
    // different actions: the source can be drained between them. Before the constructor runs
    // at C, XCHAIN mode must hold its worst-case spend plus any decoded-byte supplement.
    if(!run.error && run.skipBaseFee && run.tokenInfo && run.feePaymentMode === 2 &&
       !constructorBudgetActive(deploy, run.data['BLOCK_INDEX'])){
        let gasReserve = deploy.util.bcmul(Math.min(Number(run.gasLimit), GAS_CEILING), deploy.config['GAS_PRICE'], 8);
        if(run.chunkByteGas > 0)
            gasReserve = deploy.util.bcadd(gasReserve, run.chunkByteFee, 8);
        if(deploy.util.bcgt(gasReserve, 0) && !deploy.util.hasBalance(run.balances, run.tokenInfo['TICK_ID'], gasReserve))
            run.error = 'invalid: insufficient funds (GAS)';
    }

    // Only deferred XCHAIN deployments owe a separate decoded-byte debit.
    if(!run.error && run.tokenInfo && run.chunkByteGas > 0 && run.skipBaseFee && run.feePaymentMode === 2){
        if(!deploy.util.hasBalance(run.balances, run.tokenInfo['TICK_ID'], run.chunkByteFee))
            run.error = 'invalid: insufficient funds (GAS)';
        else
            run.balances = deploy.util.debitBalances(run.balances, run.tokenInfo['TICK_ID'], run.chunkByteFee);
    }
}

// Payment validation precedes the manifest read, so a BATCH reserves enough of its
// shared output for a possible zero-argument constructor. Once the manifest proves
// there is no constructor, put the unused share back before the next sub-command runs.
function releaseUnusedNativeBudget(deploy, run){
    if(run.runConstructor || run.pendingCodeHash !== null ||
       Number(run.feePaymentMode) !== 1 || !run.nativeFeePayment)
        return;
    let ledger = run.data['BATCH_VALUE_LEDGER'];
    let base = run.nativeFeePayment.baseNativeCoinAmount;
    let attributed = run.nativeFeePayment.nativeCoinAmount;
    if(!ledger || deploy.util.isNull(base) || !deploy.util.bcgt(attributed, base))
        return;
    let unused = deploy.util.bcsub(attributed, base, 8);
    ledger['nativeFeeConsumed'] = deploy.util.bcformat(
        deploy.util.bcsub(ledger['nativeFeeConsumed'], unused, 8), 8);
    run.nativeFeePayment.nativeCoinAmount = base;
    run.data['NATIVE_COIN_AMOUNT'] = base;
}

// Refuse a coin-paid group whose constructor could run only at a later chunk. The coin
// output buys the constructor's gas at its own block's price, so no later action re-prices it.
// An assembler with parameters is refused at once; its group stays free for a new assembler.
async function refuseDeferredNativeConstructor(deploy, run){
    if(run.error || Number(run.feePaymentMode) !== 1 ||
       !constructorBudgetActive(deploy, run.data['BLOCK_INDEX']))
        return;
    let runsLater = run.pendingCodeHash !== null && !!run.constructorParams;
    if(runsLater || (run.skipBaseFee && await constructorRuns(deploy, run)))
        run.error = DEFERRED_NATIVE_CONSTRUCTOR_STATUS;
}

module.exports = { priceDeployment, validateFeePayment, debitBaseFee,
    releaseUnusedNativeBudget, refuseDeferredNativeConstructor };
