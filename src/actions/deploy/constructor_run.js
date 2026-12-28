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
 * XChain Platform - DEPLOY: running the constructor
 *
 * Decides whether the contract's initialize runs, runs it in the VM as a
 * root execution, and clamps the gas it reports. A part of
 * actions/deploy/index.js, run by runDeployment once every check has passed
 * and the derived address exists. The constructor's state writes and
 * emissions are constructor_effects.js.
 *
 ********************************************************************/

const crypto = require('crypto');
const { executionVm } = require('../actions_class/dry_run_vm.js');
// Per-root discriminator for the ATTEST request_id / XCALL call_id preimages, shared
// with execute.js so a constructor's emissions derive ids the same way an EXECUTE's do.
const { resolveRootDiscriminator } = require('../../consensus/batch_root_discriminator.js');
const { contractGasCeilingAt, constructorBudgetActive, paidConstructorBudget } =
    require('../execute/native_metered_gas.js');
const { maxPriceAgeSecondsAt } = require('../../utility/price_age/oracle_price_age.js');
const gateRegistry = require('../../consensus/gate_registry');
const contractWork = require('../../consensus/contract_work_limit.js');

// Registry key of the activation that clamps the constructor's gas on every path.
const GAS_CEILING_EXHAUSTED_GATE = 'gas_ceiling_exhausted_heights.GAS_CEILING_EXHAUSTED_ACTIVATION';
const VM_BALANCE_SNAPSHOT_FIXED_NOTATION =
    'vm_balance_snapshot_fixed_notation.VM_BALANCE_SNAPSHOT_FIXED_NOTATION';

function renderVmBalances(util, balances){
    for(let address of Object.keys(balances)){
        for(let tick of Object.keys(balances[address]))
            balances[address][tick] = util.bcstr(balances[address][tick]);
    }
}

/**
 * Whether this deployment runs `initialize`; planConstructor explains the DEPLOY_INIT_STRICT rule.
 *
 * @param {Deploy} deploy  the DEPLOY handler (actions)
 * @param {object} run     the deployment's run state
 * @returns {Promise<boolean>}
 */
async function constructorRuns(deploy, run){
    let initStrict = await deploy.actions.protocolChanges.isEnabled('DEPLOY_INIT_STRICT', run.data['BLOCK_INDEX']);
    return initStrict ? (run.hasInitialize || !!run.constructorParams) : !!run.constructorParams;
}

/**
 * Decide whether the constructor runs and resolve its root discriminator.
 *
 * @param {Deploy} deploy  the DEPLOY handler (actions)
 * @param {object} run     the deployment's run state (mutated: totalGas, constructorError,
 *                         constructorResult, runConstructor, rootDiscrim)
 */
async function planConstructor(deploy, run){
    let data = run.data;

    /*****************************************************************
     * Constructor Execution
     ****************************************************************/

    run.totalGas = run.gasCost;
    run.constructorError = null;
    run.constructorResult = null;

    // When does the constructor run? Below DEPLOY_INIT_STRICT: only when
    // CONSTRUCTOR_PARAMS is non-empty (legacy truthy), so a contract exporting
    // `initialize` deployed with no params silently never initialised (the no-init
    // footgun) yet still committed 'valid'. At/after the flag-day: run
    // `initialize` whenever the contract exports it, regardless of params. This
    // makes the constructor impossible to silently skip - a zero-arg initialize
    // runs with no args, and an arg-expecting one deployed with none throws inside
    // execute() and REJECTS the deploy (constructorResult.success handling below)
    // instead of committing an uninitialised contract. Gate on the LOCAL block time
    // (mainnet 2026-08-07 cohort, = the CONTROLLER_GUARD / VM_BANNED_ASYNC contract-era
    // timestamp 1786060800 in protocol_changes.js); below it the trigger is byte-identical
    // to today.
    run.runConstructor = await constructorRuns(deploy, run);

    run.constructorCeiling = contractGasCeilingAt(deploy.config, data['BLOCK_INDEX']);
    if(contractWork.active(deploy.config, data) && run.feePaymentMode === 2){
        if(Number.isInteger(run.paidGasCeiling))
            run.constructorCeiling = Math.min(run.constructorCeiling, run.paidGasCeiling);
    }

    // A constructor's run pays for the source itself, so only a deploy without one owes it here.
    if(!run.runConstructor)
        run.totalGas += run.sourceGas;

    // Per-root discriminator for the constructor's subtree: a DEPLOY inside a BATCH
    // shares the transaction's single TX_VOUT with every sibling subcommand, so it
    // carries the subcommand position to stay distinct from theirs (flag-day gated,
    // src/consensus/batch_root_discriminator.js). Resolved ONCE and used by BOTH the
    // constructor's vm.execute and its emission context, which must agree exactly.
    run.rootDiscrim = await resolveRootDiscriminator(deploy.actions.protocolChanges, data['BLOCK_INDEX'], data['TX_VOUT'], data['BATCH_POSITION']);
}

/**
 * Run the constructor when the deploy needs one and the VM is available.
 *
 * @param {Deploy} deploy  the DEPLOY handler (actions.vm)
 * @param {object} run     the deployment's run state (mutated: vmRan, constructorResult,
 *                         totalGas, constructorError, error)
 */
async function executeConstructor(deploy, run){
    let data = run.data;
    if(!Number.isInteger(run.constructorCeiling))
        run.constructorCeiling = contractGasCeilingAt(deploy.config, data['BLOCK_INDEX']);
    // Run the contract's constructor now, if this deploy needs one and the VM is available
    if(!run.error && run.runConstructor && deploy.actions.vm){
        run.workTicket = contractWork.beginRootRun(deploy, data);
        if(!contractWork.ticketAdmitted(deploy, run.workTicket)){
            run.error = contractWork.BLOCK_LIMIT_STATUS;
            return;
        }
        // Derive deterministic block hash
        let blockHash = crypto.createHash('sha256')
            .update(String(data['BLOCK_INDEX']) + ':' + String(data['BLOCK_TIME']))
            .digest('hex');

        let vmLedger = await constructorLedger(deploy, run);
        run.vmRan = true;
        let vmGasCeiling = run.constructorCeiling;
        // Keep the direct constructor seam used by the clamp suite: callers that do not
        // provide a deployment utility or payment mode retain the historical gas ceiling.
        if(deploy.util && run.feePaymentMode !== undefined &&
           constructorBudgetActive(deploy, data['BLOCK_INDEX'])){
            let budget = paidConstructorBudget({
                util: deploy.util,
                gasPrice: deploy.config['GAS_PRICE'],
                leastGas: run.gasCost + run.upfrontSourceGas,
                sourceGas: run.sourceGas,
                ceilingGas: run.constructorCeiling,
                selectedGas: run.gasLimit,
                feePaymentMode: run.feePaymentMode,
                nativePayment: run.nativeFeePayment,
                balances: run.balances,
                tickId: run.tokenInfo && run.tokenInfo['TICK_ID'],
                sourcePrepaid: !run.skipBaseFee,
            });
            run.constructorGasBudget = budget.constructorGas;
            vmGasCeiling = budget.vmGasCeiling;
        }
        run.constructorResult = await callConstructor(
            deploy, run, blockHash, vmLedger, vmGasCeiling);
        let clampEveryPath = gateRegistry.activeAt(GAS_CEILING_EXHAUSTED_GATE,
            deploy.config['NETWORK'], deploy.config['COIN'], data['BLOCK_INDEX'], null);
        settleConstructorOutcome(run, clampEveryPath, vmGasCeiling);
    }
}

/**
 * The balances and token info the constructor's gateway sees.
 *
 * @param {Deploy} deploy  the DEPLOY handler (actions, indexerDb)
 * @param {object} run     the deployment's run state
 * @returns {Promise<{balances: ?object, tokenInfo: ?object}>}
 */
async function constructorLedger(deploy, run){
    let data = run.data;
    // SOURCE balances back getBalance() in the constructor (e.g. a deploy-time
    // permission gate). The contract's own derived address is freshly created
    // here, so its balance is empty; getBalance(contractAddress, ...) is null.
    // Gated on the VM_BALANCE_TOKENINFO flag-day: below activation the gateway
    // sees balances:null / tokenInfo:null (original ≤2.7.10 behaviour).
    let vmLedger = { balances: null, tokenInfo: null };
    if(await deploy.actions.protocolChanges.isEnabled('VM_BALANCE_TOKENINFO', data['BLOCK_INDEX'])){
        vmLedger = await deploy.indexerDb.buildVmBalancesAndTokenInfo(
            [data['SOURCE'], run.contractAddress], data['BLOCK_INDEX'], data['ACTION_INDEX']
        );
        let fixedNotation = gateRegistry.activeAt(VM_BALANCE_SNAPSHOT_FIXED_NOTATION,
            deploy.config['NETWORK'], deploy.config['COIN'], Number(data['BLOCK_INDEX']), null);
        if(fixedNotation)
            renderVmBalances(deploy.util, vmLedger.balances);
    }
    return vmLedger;
}

/**
 * The constructor's vm.execute call: a root execution of `initialize`.
 *
 * @param {Deploy} deploy     the DEPLOY handler (actions, config, indexerDb, providerDeadlineWindows)
 * @param {object} run        the deployment's run state
 * @param {string} blockHash  the deterministic block hash for the block context
 * @param {{balances: ?object, tokenInfo: ?object}} vmLedger  the gateway's ledger view
 * @returns {Promise<object>} the VM result
 */
async function callConstructor(deploy, run, blockHash, vmLedger, constructorGasCeiling){
    let data = run.data;
    let constructorParams = run.constructorParams;
    let maxPriceAgeSeconds = maxPriceAgeSecondsAt(
        deploy.config, deploy.config['NETWORK'], deploy.config['COIN'], data['BLOCK_INDEX']);
    return await executionVm(deploy.actions).execute({
        code:             run.code,
        state:            {},
        method:           'initialize',
        // Empty CONSTRUCTOR_PARAMS => zero args ([]), not ['']. ''.split('|')
        // would pass a single empty-string arg; under DEPLOY_INIT_STRICT a
        // params-less constructor must receive no args.
        params:           constructorParams ? constructorParams.split('|') : [],
        caller:           data['SOURCE'],
        contractAddress:  run.contractAddress,
        contractIndex:    data['ACTION_INDEX'],
        // The tx hash + root action index + empty call-path anchor the
        // deterministic attestation request_id:
        //   sha256(txHash:rootActionIndex:callPath:contractIndex:emissionIndex)
        // A constructor is a root execution, so its call-path is ''
        // (same as a top-level user EXECUTE).
        txHash:           data['TX_HASH'],
        actionIndex:      data['ACTION_INDEX'],
        callPath:         '',
        // Root discriminator = the DEPLOY's on-chain output index (VM opt name), with the
        // BATCH subcommand position appended when this DEPLOY is one (flag-day gated).
        rootActionIndex:  run.rootDiscrim,
        // A constructor is a root execution: emitted cross-contract calls
        // run at depth 1, same as calls emitted by a user EXECUTE.
        callDepth:        0,
        // Explicit top-level ceiling: a constructor is a root
        // execution, so it runs under the same ceiling as a top-level
        // EXECUTE. Passing it explicitly (instead of relying on the VM's
        // constructor-time default) keeps the ceiling the clamp below
        // assumes on resource termination
        // bound to the ceiling the VM actually enforced.
        gasCeiling:       constructorGasCeiling,
        blockContext: {
            height:    data['BLOCK_INDEX'],
            timestamp: data['BLOCK_TIME'],
            hash:      blockHash
        },
        balances:         vmLedger.balances,
        tokenInfo:        vmLedger.tokenInfo,
        network:          deploy.config['NETWORK'],
        oracleData:       await ((deploy.actions && deploy.actions.hubDb) || deploy.indexerDb).getOracleDataForVM(data['BLOCK_INDEX'], data['BLOCK_TIME'], maxPriceAgeSeconds),
        crossChainData:   await deploy.indexerDb.getCrossChainDataForVM(data['BLOCK_INDEX']),
        // Expose each poll's electorate TICK in the VM snapshot at/after the flag-day.
        pollData:         await deploy.indexerDb.getPollResultsForVM(data['BLOCK_INDEX'], await deploy.actions.protocolChanges.isEnabled('VOTE_POLL_TICK_VISIBLE', data['BLOCK_INDEX'])),
        providerDeadlines: deploy.providerDeadlineWindows,
        providerRequestBytes: deploy.providerRequestByteLimits
    });
}

/**
 * Clamp the constructor's gas into totalGas and turn a failure into the deploy's verdict.
 *
 * @param {object}  run             the deployment's run state (mutated: totalGas, constructorError, error)
 * @param {boolean} clampEveryPath  the gas-ceiling exhaustion activation is live at this block
 */
function settleConstructorOutcome(run, clampEveryPath, constructorGasCeiling){
    let constructorResult = run.constructorResult;
    // Defense-in-depth (consensus): mirror the gasUsed clamp in actions/execute/settle.js so a
    // resource termination in the constructor can never cause totalGas (hashed via
    // contract_executions.gas_used into contract_hash) to diverge across validators. The
    // VM already clamps these; this guards a VM regression. Keep the family regex
    // identical to util.vmFailureStatus and execute/settle.js (out_of_gas included so the
    // regexes never drift; it is a no-op for the fee since out_of_gas == ceiling already).
    let constructorGas = constructorResult.gasUsed;
    if(!constructorResult.success && /^(out_of_gas|timeout|out_of_memory|out_of_stack|out_of_resource)\b/.test(String(constructorResult.error)))
        constructorGas = constructorGasCeiling;
    // Past the activation, clamp on every path as the EXECUTE settle does. A constructor
    // that swallowed a gas exhaustion and then threw reports a generic 'error:' with up
    // to one charge past the ceiling, which the family regex above does not catch, so the
    // overshoot reached totalGas and the hashed contract_executions.gas_used. One that
    // swallowed and then returned settles valid, and there the overshoot is also billed.
    // Below the activation the raw value is kept so history replays unchanged.
    if(clampEveryPath)
        constructorGas = Math.min(constructorGas, constructorGasCeiling);
    run.constructorGas = constructorGas;
    run.totalGas += constructorGas;

    if(!constructorResult.success){
        run.constructorError = 'constructor failed: ' + constructorResult.error;
        run.error = 'invalid: ' + run.constructorError;
    }
}

module.exports = { constructorRuns, planConstructor, executeConstructor };
