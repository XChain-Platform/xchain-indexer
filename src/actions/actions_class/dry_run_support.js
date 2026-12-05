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
 * XChain Indexer - Actions class: dry-run engine parts
 *
 * The pieces of Actions.dryRunAction that do not touch the transaction or its epoch
 * fence: the synthetic transaction, the advisory fee-balance read, the verdict read-back
 * and the result shape. dryRunAction itself (in actions_class/quote_surfaces.js) keeps the
 * transaction, the two epoch-fenced runs and the rollback. Plain functions taking the Actions instance
 * explicitly, so a test context that borrows Actions.prototype.dryRunAction alone works.
 *
 ********************************************************************/

const { getLogger } = require('../../observability/index.js');
const gateRegistry = require('../../consensus/gate_registry.js');
const { prelaunchAdmits } = require('../../consensus/gates/mainnet_launch_gate.js');
const { prelaunchInput } = require('../../XChainIndexer/block_admission.js');
const { foldLegVerdicts } = require('../send/leg_verdicts.js');

// Actions that debit VM gas without a fees row (DEPLOY includes its chunk carriers).
const VM_GAS_ACTIONS = new Set(['EXECUTE', 'DEPLOY']);

// The verdict for a transaction the mainnet launch gate refuses: the chain never processes it.
const NOT_ADMITTED_BEFORE_LAUNCH = 'invalid: not admitted before mainnet launch ' +
    '(only validator and seed-source transactions are indexed until then)';

// True when the mainnet launch gate admits `tx`, read with the block loop's own inputs and gate
// values (block_passes.js runOpeningPasses). Judged at `tx.block_time`, the tip for a dry-run
// (see syntheticDryRunTx for why that is not the block the transaction lands in).
function launchGateAdmits(actions, tx){
    const network = actions.config['NETWORK'];
    return prelaunchAdmits(prelaunchInput(tx, { network, coin: actions.config['COIN'], blockTime: tx.block_time }), {
        launchTime:  gateRegistry.get('mainnet_launch_activation.MAINNET_LAUNCH_ACTIVATION')[network],
        seedSources: gateRegistry.get('prelaunch_seed_sources.PRELAUNCH_SEED_SOURCES')
    }) === true;
}

async function rollbackPreservingError(db, cause, context){
    try {
        await db.rollbackTransaction();
    } catch(rollbackError){
        const causeText = (cause && cause.message) || cause;
        const rollbackText = (rollbackError && rollbackError.message) || rollbackError;
        try {
            getLogger().error(context + ' rollback failed while unwinding after: ' + causeText +
                '; rollback error: ' + rollbackText);
        } catch(_logError){}
    }
}

// The synthetic transaction a dry-run feeds processTransaction.
// Carries the TIP's index and time, so every height- or time-keyed rule and the fee price read
// are judged at tip; a broadcast lands at tip+1 or later, where an activation can flip the verdict
// or fee either way. Not stamped tip+1: isEnabled reads that block's time, which does not exist yet.
// `rawData` (optional) is the caller's literal wire, used as-is in place of the rebuilt string.
function syntheticDryRunTx(actions, { action, params, source, feeOutputs, probeFeeDestination,
                                      blockIndex, blockTime, guardInert, feeProbe, batchFeeQuote,
                                      batchFeeQuoteExact, rawData }){
    let txOutputs = Array.isArray(feeOutputs) ? feeOutputs : [];
    if(txOutputs.length === 0 && probeFeeDestination)
        // Decimal coin units (decoder-shaped outputs); 21M coin exceeds any fee band.
        txOutputs = [{ address: probeFeeDestination, value: '21000000.00000000' }];

    // Synthetic transaction mirroring what the decoder feeds processTransaction. The tx_hash
    // is unique + clearly marked; it and any handler writes vanish on rollback. The decoder
    // hardcodes transaction fee to 0, which also keeps data['FEE'] identical here.
    return {
        data:          (typeof rawData === 'string') ? rawData : [action].concat(params).join('|'),
        source:        source,
        destination:   null,
        amount:        null,
        tx_hash:       'DRYRUN-' + blockIndex + '-' + (actions._dryRunSeq = (actions._dryRunSeq || 0) + 1),
        vout:          0,
        block_index:   blockIndex,
        block_time:    blockTime,
        fee:           0,
        source_pubkey: null,
        tx_outputs:    txOutputs,
        raw_data:      null,
        // Every synthetic run keeps read-only verdict disclosures. Decoded
        // transactions never carry this marker.
        dry_run:       true,
        // Marks a run whose controller guards must NOT enter the VM (the public
        // feequote path; see computeFeeQuote). Set only here on the synthetic tx and
        // only when the caller asks, so it is absent from every decoder-fed block tx
        // and from the API-key-gated feequotedryrun path (which opts to run the VM).
        guard_inert:   guardInert === true,
        // Marks a run that has no real transaction behind it, so a handler check that
        // matches a required OUTPUT cannot be satisfied by anything the caller could
        // have done. The native-coin fee check is already served by the probe output
        // above; the oracle usage fee is checked the same way and had no
        // counterpart, so every Mode B dispenser quoted and pre-flighted
        // `invalid: ORACLE_ADDRESS (missing oracle fee output)` - a refusal no client
        // can act on, because the amount it demands is what the refused quote exists
        // to compute. Set by the two public read-only surfaces (computeFeeQuote,
        // computePreflight) and never by feequotedryrun, whose whole purpose is to
        // reproduce what a real broadcast would do with the outputs it was handed.
        fee_probe:     feeProbe === true,
        // Narrow marker for computeFeeQuote's mandatory-native BATCH run. It lets the
        // batch dispatch EXECUTE for in-order pricing while the ordinary public preflight
        // continues to refuse every VM-reaching sub-command.
        batch_fee_quote: batchFeeQuote === true,
        // Prove the BATCH run came from the API-key-gated exact quote before its dispatch
        // guard permits EXECUTE. The keyless feequote never sets this marker.
        batch_fee_quote_exact: batchFeeQuoteExact === true
    };
}

// The payer's fee-token balance at PRE-action state, read inside this
// transaction so it is the same snapshot the handler's own balance check reads.
// Read-only by construction: getAddressId returns null for an address the ledger
// has never seen (createAddress would WRITE one), so quoting from a fresh address
// stays a pure read. Strictly advisory - any failure degrades to null and the
// handler's verdict stands untouched.
// `runInEpoch` runs the read under the dry-run's epoch fence (dryRunAction supplies it).
async function sourceFeeBalanceOrNull(runInEpoch, indexerDb, source, feeBalanceTick){
    try {
        return await runInEpoch(async () => {
            let addressId = await indexerDb.getAddressId(source);
            if(addressId === null || addressId === undefined) return '0';
            let tickId = await indexerDb.getTickerId(feeBalanceTick);
            if(tickId === null || tickId === undefined) return null;
            let balances = await indexerDb.getAddressBalances(addressId);
            let balance  = balances ? balances[tickId] : null;
            return (balance === null || balance === undefined) ? '0' : String(balance);
        });
    } catch(e){
        getLogger().warn('dry-run fee-balance read failed: ' + ((e && e.message) ? e.message : e));
        return null;
    }
}

// Keep the abandoned promise's late settlement (typically the epoch fence firing)
// from surfacing as an unhandledRejection; the fence, not this handler, is what
// stops the zombie's writes.
function quietAbandonedRun(dryRunProcessing){
    dryRunProcessing.catch((e) => {
        getLogger().warn('Abandoned fee-quote dry-run settled after watchdog: ' +
            ((e && e.message) ? e.message : e));
    });
}

// A multi-leg SEND settles each leg on its own and leaves STATUS holding the LAST leg's
// verdict, which is not the action's: the leg verdicts the probe kept (send/settle.js
// recordProbeLegVerdict) answer instead. The quote reads 'valid' only when every leg settles;
// otherwise it carries the first refused leg's own status, so every consumer that keys on the
// status string (isGuardInertError, the fee quote) still sees a real chain verdict. `legs`
// lists each leg in settle order so a composer can see which will settle.
function applyLegVerdicts(resultData, verdict, isGuardInert){
    let legs = resultData ? resultData['PROBE_LEG_VERDICTS'] : null;
    let folded = foldLegVerdicts(legs, isGuardInert);
    if(!folded) return;
    verdict.legs = folded.legs;
    verdict.status = folded.status;
}

// Read the handler's verdict, staged fee and probe disclosures off a finished run into
// `verdict`, field by field in the order the run exposes them, while the transaction is
// still open. Filling the caller's object (rather than returning a new one) keeps what was
// read before a throw, exactly as when these were assignments inside dryRunAction's try.
async function readDryRunVerdict(actions, resultData, verdict){
    // Prefer the QUOTED action's own verdict over whatever the record holds now: a
    // follow-on matcher runs inside the handler and overwrites both fields with the
    // match's (see processAction). Quoting an ORDER must answer for the ORDER. A BATCH answers
    // for itself: a capture there belongs to a filling sub-command, never to the batch.
    let batched = !!resultData && Object.prototype.hasOwnProperty.call(resultData, 'BATCH_POSITION');
    let primary = batched ? null : actions._primaryVerdict;
    verdict.status = primary
        ? primary.status
        : ((resultData && resultData['STATUS'] !== undefined) ? resultData['STATUS'] : null);
    verdict.action = resultData && resultData['ACTION'];
    if(!batched && !primary)
        applyLegVerdicts(resultData, verdict, (status) => actions.util.isGuardInertError(status));
    // Extract the handler-computed fee while the transaction is still open (the row
    // vanishes on rollback). `amount` is XCHAIN-denominated in every payment mode.
    let actionIndex = primary
        ? primary.actionIndex
        : ((resultData && resultData['ACTION_INDEX'] !== undefined) ? resultData['ACTION_INDEX'] : null);
    // A BATCH hands its record to each sub-command in turn (batch/index.js prepareSubCommand), so
    // ACTION_INDEX now names the LAST sub-command's row. The batch owes the sum its sub-commands
    // each staged, so no single row answers for it, and the figure is withheld rather than wrong.
    if(batched)
        verdict.feeWithheld = true;
    else if(actionIndex !== null)
        verdict.feeRecord = await actions.indexerDb.getFeeRecord(actionIndex);
    if(!batched && resultData && Object.prototype.hasOwnProperty.call(resultData, 'PROBE_SETTLED_GAS_FEE'))
        verdict.settledGasFee = String(resultData['PROBE_SETTLED_GAS_FEE']);
    if(resultData && Array.isArray(resultData['PROBE_SUB_VERDICTS']))
        verdict.subCommands = resultData['PROBE_SUB_VERDICTS'];
    if(resultData && Array.isArray(resultData['PROBE_BATCH_FEES']))
        verdict.batchFees = resultData['PROBE_BATCH_FEES'].slice();
    if(resultData && resultData['PROBE_ORACLE_FEES'] &&
       typeof resultData['PROBE_ORACLE_FEES'] === 'object' &&
       Object.keys(resultData['PROBE_ORACLE_FEES']).length > 0)
        verdict.oracleFeesOwed = resultData['PROBE_ORACLE_FEES'];
    if(resultData && Array.isArray(resultData['PROBE_NATIVE_FEE_LEGS']))
        verdict.nativeFeeLegs = resultData['PROBE_NATIVE_FEE_LEGS'].slice();
    if(resultData && Object.prototype.hasOwnProperty.call(resultData, 'BATCH_POSITION')){
        let payments = actions.util.probePaymentDisclosure(resultData);
        if(payments){
            verdict.nativeFeeOwed = payments.nativeFeeOwed;
            if(Object.keys(payments.coinPaymentsOwed).length > 0)
                verdict.coinPaymentsOwed = payments.coinPaymentsOwed;
        }
    }
    if(resultData && resultData['SOURCE'] !== undefined)
        verdict.guardGasFee = actions.util.guardGasTotal(resultData['SOURCE']);
}

// The quoted XCHAIN fee. VM actions debit GAS without a fees row, so their figure is the
// handler's disclosed settled debit (paid whatever the status); a VM action with neither
// reads as unknown, because a missing row there does not mean the run was free.
function dryRunFee(verdict, dryRunError, action){
    if(dryRunError || verdict.feeWithheld) return null;
    if(verdict.feeRecord) return String(verdict.feeRecord.amount);
    if(verdict.settledGasFee !== undefined) return String(verdict.settledGasFee);
    if(VM_GAS_ACTIONS.has(String(action || '').toUpperCase())) return null;
    return verdict.status === 'valid' ? '0' : null;
}

// The dryRunAction result shape.
function dryRunOutcome(blockIndex, blockTime, verdict, dryRunError, sourceFeeBalance){
    return {
        blockIndex: blockIndex,
        blockTime:  blockTime,
        status:     verdict.status,
        error:      dryRunError,
        // null, never '0', when the read-back failed or a batch withheld its fee:
        // '0' would tell a confirm screen it is free without a complete verdict.
        xchainFee:  dryRunFee(verdict, dryRunError, verdict.action),
        guardGasFee: dryRunError || verdict.feeWithheld || verdict.status !== 'valid'
                   ? null : String(verdict.guardGasFee || '0'),
        sourceFeeBalance: sourceFeeBalance,
        subCommands:      verdict.subCommands,
        legs:             verdict.legs,
        oracleFeesOwed:   verdict.oracleFeesOwed,
        nativeFeeOwed:    verdict.nativeFeeOwed,
        coinPaymentsOwed: verdict.coinPaymentsOwed,
        nativeFeeLegs:    verdict.nativeFeeLegs || null,
        batchFees:        verdict.batchFees || null
    };
}

module.exports = { syntheticDryRunTx, sourceFeeBalanceOrNull, quietAbandonedRun, readDryRunVerdict, dryRunOutcome,
                   launchGateAdmits, rollbackPreservingError, NOT_ADMITTED_BEFORE_LAUNCH };
