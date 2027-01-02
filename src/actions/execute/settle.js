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
 * XChain Platform Action - EXECUTE : settlement
 *
 * What the run costs and what it leaves behind: the gas clamps every node must
 * agree on, the execution record, and the ledger debit. Runs for every EXECUTE,
 * including one rejected before the VM. Called with the EXECUTE handler as
 * `this` (see ./index.js).
 *
 ********************************************************************/

'use strict';

const { getLogger } = require('../../observability/index.js');
const { logField } = require('../../util/log_field.js');
const gateRegistry = require('../../consensus/gate_registry');
const xchainFeeLane = require('../../consensus/xchain_fee_lane.js');
const contractCoinFee = require('../../consensus/contract_coin_fee.js');

const EXECUTE_FEE_CAP_KEY = 'execute_fee_cap_activation.EXECUTE_FEE_CAP_ACTIVATION';

// Consensus clamps on the gas this run reports. Both are no-ops when the VM
// honours the ceiling it was given; they exist so a VM regression cannot make
// the fee diverge between validators.
function clampVmGas(ctx){
    // Defense-in-depth (consensus): resource terminations report a gasUsed
    // captured at a machine-/GC-/stack-/timing-dependent point. The VM already
    // clamps these to the ceiling, but clamp here too so a VM regression (or an
    // older bundled VM) can never make fee = gasUsed * GAS_PRICE diverge across
    // validators and fork. The family regex MUST stay identical to util.vmFailureStatus
    // (out_of_gas is included so the two regexes never drift; it is a no-op for the
    // fee since out_of_gas already reports gasUsed == ceiling). The clamp target is
    // this run's OWN ceiling: for a cross-contract callee that is its caller-funded
    // reservation, not the protocol ceiling (a 1M clamp against a 50k reservation
    // would diverge the parent's refund settlement).
    if(ctx.vmFailed && /^(out_of_gas|timeout|out_of_memory|out_of_stack|out_of_resource)\b/.test(String(ctx.vmError))){
        ctx.gasUsed = ctx.execCeiling;
    }

    // ...and enforce the same ceiling on EVERY path, success included. The clamp above
    // only fires for a resource TERMINATION, but a SUCCESS result carries the VM's
    // gasUsed verbatim, and the tracker adds a charge to `used` before deciding whether
    // it exhausted the limit, so a swallowed charge-site throw returns success with
    // gasUsed a charge over the ceiling. Unclamped that bills a caller-funded run past
    // its own reservation and, for a cross-contract callee, makes VM_GAS_UNUSED_SUBTREE
    // below under-refund the parent. Same shape runControllerGuard already settles on
    // (Math.min against guardCeiling), and a no-op whenever the VM honours the ceiling:
    // the pre-VM value here is VM_EXECUTE_BASE, which is below MIN_CALL_GAS, the floor
    // every reservation is validated against. execCeiling, never GAS_CEILING: clamping a
    // callee to the protocol ceiling would diverge the parent's refund settlement.
    ctx.gasUsed = Math.min(ctx.gasUsed, ctx.execCeiling);
}

function settleGasFee(ctx){
    let data = ctx.data;

    // Gas settlement. gasBilled = this run's metered usage minus the unused
    // reservations refunded by its completed callees. By induction each
    // callee's gasUnusedSubtree already nets ITS children, so subtracting the
    // direct children here settles the whole subtree. Bounds (now enforced above,
    // not merely assumed): 0 <= gasBilled <= gasUsed <= execCeiling.
    ctx.gasBilled = Math.max(0, ctx.gasUsed - ctx.nestedGasUnused);

    // Recalculate fee based on billed gas
    ctx.fee = this.util.bcmul(ctx.gasBilled, this.config['GAS_PRICE'], 8);

    // Surface this run's unused reservation to the parent processEmission
    // (only meaningful when this parse IS a cross-contract callee).
    if(data['IS_EMISSION'] && Number.isInteger(data['VM_GAS_LIMIT']))
        data['VM_GAS_UNUSED_SUBTREE'] = Math.max(0, ctx.execCeiling - ctx.gasBilled);
}

// The XCHAIN-balance fee debit is capped at the GAS the caller holds when it settles.
// Admission checks only VM_EXECUTE_BASE, and the run is metered against the protocol
// ceiling, so the metered fee can exceed the caller's balance; an emitted ATTEST or XCALL
// can also spend the caller's GAS during the run. An uncapped debit drives the balance
// negative, which the state commitment's leaf encoder refuses, so the block never commits.
// Same rule as the controller-guard bill (util.clampGuardFeeToBalance): the run's outcome
// stands, the fee is capped at the held balance and floored at zero, and gasBilled keeps
// the metered figure for the execution record. The balance is the caller's full ledger
// net, the read updateBalances projects, so this execution's emissions are counted.
// Gated on execute_fee_cap_activation (the settling block's own height): below it the full
// metered fee is debited and no balance is read, byte-identical to the rule before the gate,
// because a later action in the same block can re-credit the caller and the state commitment
// reads end-of-block nets, so such blocks commit with the uncapped debit.
async function capFeeToHeldGas(ctx){
    if(ctx.error || ctx.skipFee || !ctx.tokenInfo || ctx.feePaymentMode !== 2 || !this.util.bcgt(ctx.fee, 0))
        return;
    if(!gateRegistry.activeAt(EXECUTE_FEE_CAP_KEY, this.config['NETWORK'], this.config['COIN'], Number(ctx.data['BLOCK_INDEX']), null))
        return;
    let held = await this.indexerDb.getAddressBalances(ctx.data['SOURCE']);
    ctx.fee = this.util.clampGuardFeeToBalance(held, ctx.tokenInfo['TICK_ID'], ctx.fee);
}

async function recordExecution(ctx){
    let data = ctx.data;

    // Determine final status
    let status = ctx.error ? ctx.error : (ctx.vmStatus || 'valid');
    data['STATUS'] = status;

    // Surface the run outcome for system injectors (the XEXEC handler relays
    // these to the source chain as the cross-chain call result). Consensus-safe:
    // all three are deterministic products of the run.
    data['VM_RETURN_VALUE']  = (status === 'valid') ? ctx.vmReturnValue : null;
    if(status === 'valid' && ctx.vmReturnOversize)
        data['VM_RETURN_OVERSIZE'] = true;
    data['VM_ERROR_MESSAGE'] = ctx.error || ctx.vmError || null;
    data['VM_GAS_BILLED']    = ctx.gasBilled;

    // Print status message
    getLogger().info("\t EXECUTE : contract=" + logField(data['CONTRACT_ACTION_INDEX']) + ' : method=' + logField(data['METHOD']) + ' : gas=' + logField(ctx.gasBilled) + ((Number(data['CALL_DEPTH']) || 0) > 0 ? ' : depth=' + logField(data['CALL_DEPTH']) : '') + ' : ' + logField(data['STATUS']));

    // Create execution record. GAS_USED is the BILLED gas (metered usage net
    // of callee refunds); GAS_LIMIT is this run's ceiling (the caller-funded
    // reservation for a cross-contract callee, the protocol ceiling otherwise).
    await this.indexerDb.createContractExecution({
        ACTION_INDEX    : data['ACTION_INDEX'],
        CONTRACT_INDEX  : data['CONTRACT_ACTION_INDEX'],
        CALLER          : data['SOURCE'],
        METHOD_NAME     : data['METHOD'],
        INPUT_PARAMS    : data['METHOD_PARAMS'],
        GAS_USED        : ctx.gasBilled,
        GAS_LIMIT       : ctx.execCeiling,
        STATUS          : status,
        ERROR_MESSAGE   : ctx.error || ctx.vmError || null,
        EMITTED_COUNT   : ctx.emittedCount,
        BLOCK_INDEX     : data['BLOCK_INDEX'],
        FEE_PAYMENT_MODE: shouldRecordFee.call(this, ctx) ? ctx.feePaymentMode : null
    });
}

function shouldRecordFee(ctx){
    return !ctx.error && !ctx.skipFee &&
        contractCoinFee.chargeable(this.config, ctx.data, ctx.tokenInfo) && this.util.bcgt(ctx.fee, 0);
}

function executionFee(ctx){
    let data = ctx.data;
    return {
        ACTION_INDEX      : data['ACTION_INDEX'],
        SOURCE            : data['SOURCE'],
        TICK              : ctx.gas,
        AMOUNT            : ctx.fee,
        METHOD            : 1,
        GAS_COST          : ctx.gasBilled,
        GAS_PRICE         : this.config['GAS_PRICE'],
        XCHAIN_AMOUNT     : ctx.fee,
        PAYMENT_MODE      : ctx.feePaymentMode,
        NATIVE_COIN_AMOUNT: data['NATIVE_COIN_AMOUNT'] || null,
        NATIVE_COIN       : data['NATIVE_COIN'] || null,
        ORACLE_ROUND      : data['ORACLE_ROUND'] || null,
        FEE_PREFERENCE    : 1,
        FEE_VERSION       : 2
    };
}

async function applyLedgerChanges(ctx){
    let data = ctx.data;

    // Store the SOURCE and GAS tick in addresses list
    this.util.addAddressTicker(data['SOURCE'], ctx.gas);

    // Array of credits and debits
    let credits = [],
        debits  = [];

    // Record the metered fee through the common fee path. Its destroy method preserves the
    // existing ledger-paid burn as one debit, while native payment records history without a
    // ledger change. A failed VM run (revert / out_of_gas / timeout) leaves `error` null, so
    // the caller still pays. From execute_fee_cap_activation capFeeToHeldGas has already capped
    // a ledger fee at the GAS the source holds. But an EXECUTE rejected before the VM ran
    // (insufficient GAS funds / inactive contract / sleeping source) sets `error`
    // and must NOT record a ledger debit: burning gas the source never had drops
    // ledger supply while getAddressBalances (which only iterates credit ticks)
    // leaves the balances projection unchanged (balance = ledger + 1, SanityError).
    if(!ctx.error && !ctx.skipFee && contractCoinFee.chargeable(this.config, data, ctx.tokenInfo) && data['DRY_RUN'] === true &&
       (ctx.feePaymentMode === 2 || data['FEE_PROBE'] === true))
        data['PROBE_SETTLED_GAS_FEE'] = String(ctx.fee);
    if(shouldRecordFee.call(this, ctx))
        [credits, debits] = await this.util.processTransactionFees(
            this.indexerDb, credits, debits, executionFee.call(this, ctx));
    else if(!ctx.error && !ctx.skipFee && ctx.tokenInfo && ctx.feePaymentMode === 2)
        debits.push(xchainFeeLane.destroyedFee([ctx.gas, ctx.fee, data['SOURCE']]));

    // Process any transaction ledger changes (credits / debits)
    await this.util.processTransactionLedgerChanges(this.indexerDb, data, credits, debits);

    // Get a list of tickers & addresses
    let tickers   = this.util.getTickersList(),
        addresses = Object.keys(this.util.getAddressesList());

    // Update address balances and token supply
    await this.indexerDb.updateBalances(addresses);
    await this.indexerDb.updateTokens(tickers);

    // Create action mappings
    await this.mapper.createMappings(data);
}

async function settleExecution(ctx){
    // A VM-execution failure (revert / timeout / runtime error) is NOT a
    // pre-VM rejection: the contract DID run and consumed gas, so the caller pays for the
    // failed attempt (see the gas-debit note below). Atomicity is preserved: state changes
    // and emissions are applied only on vmResult.success. We record a dedicated execution
    // status ('reverted' / 'out_of_resource' / 'failed', via
    // util.vmFailureStatus) and deliberately leave
    // `error` null so the gas debit fires, mirroring the in-memory debit taken before the
    // VM ran. (Leaving it as a generic 'invalid:' error would skip the debit, letting any
    // caller burn up to the gas ceiling / CPU limit for free, which is a node-DoS vector.)
    ctx.vmFailed = Boolean(ctx.vmError) && !ctx.error;
    ctx.vmStatus = ctx.vmFailed ? this.util.vmFailureStatus(ctx.vmError) : null;

    clampVmGas(ctx);
    settleGasFee.call(this, ctx);
    await capFeeToHeldGas.call(this, ctx);
    await recordExecution.call(this, ctx);
    await applyLedgerChanges.call(this, ctx);
}

module.exports = { settleExecution };
