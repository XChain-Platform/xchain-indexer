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
 * XChain Platform - DEPLOY: gas settlement, execution record and ledger
 *
 * The deployment's last steps: the gas actually charged (nested refunds and
 * the deferred split applied), the contract_executions row, and the single
 * ledger write with balances, token supply and mappings. A part of
 * actions/deploy/index.js, run by runDeployment after the constructor's
 * effects.
 *
 ********************************************************************/

const gateRegistry = require('../../consensus/gate_registry.js');
const xchainFeeLane = require('../../consensus/xchain_fee_lane.js');

const DEPLOY_FAILED_RUN_FEE_GATE =
    'deploy_failed_run_fee_activation.DEPLOY_FAILED_RUN_FEE_ACTIVATION';

/**
 * Settle the gas charged: refund unused nested reservations, split off a deferred base.
 *
 * @param {Deploy} deploy  the DEPLOY handler (config, util)
 * @param {object} run     the deployment's run state (mutated: totalGas, fee, chargedGas)
 */
function settleGas(deploy, run){
    // Refund unused cross-contract reservations from constructor emissions
    // (mirrors actions/execute/index.js gas settlement; no-op when no emit.execute).
    if(run.nestedGasUnused > 0){
        run.totalGas = Math.max(0, run.totalGas - run.nestedGasUnused);
        run.fee = deploy.util.bcmul(run.totalGas, deploy.config['GAS_PRICE'], 8);
    }

    // The deferred deployment's split, applied to both halves of the same number: a deferred deployment's base
    // component was charged at the assembler, so this action charges - and records as
    // gas_used - the constructor gas and any decoded bytes owed in its payment mode.
    // The base alone is prepaid; inline deployments keep totalGas unchanged.
    let prepaidGas = run.gasCost - run.chunkByteGas;
    run.chargedGas = run.skipBaseFee ? Math.max(0, run.totalGas - prepaidGas) : run.totalGas;
    run.fee = deploy.util.bcmul(run.chargedGas, deploy.config['GAS_PRICE'], 8);
    run.workGas = run.vmRan
        ? Math.max(0, Number(run.constructorGas || 0) - Number(run.nestedGasUnused || 0)) : 0;
}

/**
 * The constructor's contract_executions row.
 *
 * @param {Deploy} deploy  the DEPLOY handler (actions, indexerDb)
 * @param {object} run     the deployment's run state
 */
async function writeExecutionRecord(deploy, run){
    let data = run.data;
    let chargedGas = run.chargedGas;

    // The fee mode is persisted only from the DEPLOY_DEFERRED_ASSEMBLY flag-day, because
    // that is the first block at which anything reads it: a deployment deferred to a later
    // action must charge constructor gas in the mode its assembler already paid the base
    // fee in, and cannot re-derive that from its own transaction. Below the flag-day the
    // column stays NULL so a from-genesis replay writes exactly the row it wrote before.
    let recordFeePaymentMode = await deploy.actions.protocolChanges.isEnabled('DEPLOY_DEFERRED_ASSEMBLY', data['BLOCK_INDEX']);

    // Create execution record
    await deploy.indexerDb.createContractExecution({
        ACTION_INDEX    : data['ACTION_INDEX'],
        CONTRACT_INDEX  : data['ACTION_INDEX'], // contract_index = its own action_index
        CALLER          : data['SOURCE'],
        METHOD_NAME     : 'constructor',
        INPUT_PARAMS    : run.constructorParams || '',
        GAS_USED        : chargedGas,
        GAS_LIMIT       : run.gasLimit || chargedGas,
        STATUS          : run.status,
        // A pending landing is not a failure, so it carries no error detail: the status
        // itself says the group is waiting for its carriers.
        ERROR_MESSAGE   : run.landedPending ? null : (run.error || null),
        EMITTED_COUNT   : run.constructorResult ? run.constructorResult.emittedActions.length : 0,
        BLOCK_INDEX     : data['BLOCK_INDEX'],
        // A deferred assembler or, after activation, the immediate group's winning carrier.
        // Inline deployments leave the consumption marker NULL.
        ASSEMBLER_ACTION_INDEX : run.assemblerActionIndex,
        FEE_PAYMENT_MODE       : recordFeePaymentMode ? run.feePaymentMode : null
    });
}

// Cap a failed VM run's settled fee at the GAS the source still holds. Same-action
// pending debits are not visible to the balance read yet, so reserve them first.
async function failedRunFee(deploy, run){
    let data = run.data;
    if(!run.error || !run.vmRan || run.landedPending || !run.tokenInfo ||
       run.feePaymentMode !== 2 || !deploy.util.bcgt(run.fee, 0))
        return null;
    if(!gateRegistry.activeAt(DEPLOY_FAILED_RUN_FEE_GATE, deploy.config['NETWORK'],
        deploy.config['COIN'], Number(data['BLOCK_INDEX']), null))
        return null;

    let tickId = run.tokenInfo['TICK_ID'];
    let held = await deploy.indexerDb.getAddressBalances(data['SOURCE']);
    let balance = held && Object.prototype.hasOwnProperty.call(held, tickId) &&
        !deploy.util.isNull(held[tickId]) ? held[tickId] : 0;
    let pending = run.pendingDebits
        .filter(d => String(d[0]) === String(run.gas) && d[2] === data['SOURCE'])
        .reduce((sum, d) => deploy.util.bcadd(sum, d[1], 8), '0');
    let available = deploy.util.bcsub(balance, pending, 8);
    return deploy.util.clampGuardFeeToBalance({ [tickId]: available }, tickId, run.fee);
}

/**
 * The deployment's single ledger write, then balances, token supply and mappings.
 *
 * @param {Deploy} deploy  the DEPLOY handler (util, indexerDb, mapper)
 * @param {object} run     the deployment's run state
 */
async function writeLedger(deploy, run){
    await capDeployFeeToHeldGas(deploy, run);
    let data = run.data;
    let gas = run.gas;

    // Store the SOURCE and GAS tick in addresses list
    deploy.util.addAddressTicker(data['SOURCE'], gas);

    // Array of credits and debits
    let credits = [],
        debits  = [];

    // Debits this action incurred before the deployment ran (the completing carrier's own
    // gas fee, which it owes whatever the deployment then does). They MUST ride this one
    // write: two ledger writes at a single action_index cannot see each other, so a split
    // would let the second debit an amount the source never had, which drops the ledger
    // supply without moving the balances projection and trips the per-block SanityError.
    for(let pendingDebit of run.pendingDebits)
        debits.push(pendingDebit);

    // Successful deployments and pending landings keep their historical debit. Once the
    // failed-run fee gate is active, a deployment whose constructor reached the VM also
    // pays its settled fee, capped at held GAS. Pre-VM rejections stay free because a
    // debit for GAS the source never had would desynchronize the supply projections.
    if((!run.error || run.landedPending) && run.tokenInfo && run.feePaymentMode === 2)
        debits.push(xchainFeeLane.destroyedFee([gas, run.fee, data['SOURCE']]));
    else {
        let cappedFee = await failedRunFee(deploy, run);
        if(cappedFee !== null && deploy.util.bcgt(cappedFee, 0))
            debits.push(xchainFeeLane.destroyedFee([gas, cappedFee, data['SOURCE']]));
    }

    // Dry-run disclosure only: the GAS this action debits its source, carried pending debits
    // included, so the fee quote reports what the ledger write below actually charges.
    if(data['DRY_RUN'] === true){
        let charged = debits.filter(d => d[0] === gas && d[2] === data['SOURCE']);
        if(charged.length)
            data['PROBE_SETTLED_GAS_FEE'] = String(charged.reduce((sum, d) => deploy.util.bcadd(sum, d[1], 8), '0'));
    }

    // Process any transaction ledger changes (credits / debits)
    await deploy.util.processTransactionLedgerChanges(deploy.indexerDb, data, credits, debits);

    // Get a list of tickers & addresses
    let tickers   = deploy.util.getTickersList(),
        addresses = Object.keys(deploy.util.getAddressesList());

    // Update address balances and token supply
    await deploy.indexerDb.updateBalances(addresses);
    await deploy.indexerDb.updateTokens(tickers);

    // Create action mappings
    await deploy.mapper.createMappings(data);
}

// Settle against the ledger after constructor effects, reserving same-write carrier fees.
async function capDeployFeeToHeldGas(deploy, run){
    if((run.error && !run.landedPending) || !run.tokenInfo || run.feePaymentMode !== 2 || !deploy.util.bcgt(run.fee, 0))
        return;
    if(!gateRegistry.activeAt('deploy_fee_cap_activation.DEPLOY_FEE_CAP_ACTIVATION',
        deploy.config['NETWORK'], deploy.config['COIN'], Number(run.data['BLOCK_INDEX']), null))
        return;
    const held = Object.assign({}, await deploy.indexerDb.getAddressBalances(run.data['SOURCE']));
    const tickId = run.tokenInfo['TICK_ID'];
    for(const [tick, amount, address] of run.pendingDebits){
        if(String(tick) === String(run.gas) && address === run.data['SOURCE'])
            held[tickId] = deploy.util.bcsub(held[tickId] || 0, amount, 18);
    }
    run.fee = deploy.util.clampGuardFeeToBalance(held, tickId, run.fee);
}

module.exports = { settleGas, writeExecutionRecord, writeLedger };
