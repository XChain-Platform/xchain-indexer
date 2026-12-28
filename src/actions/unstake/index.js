const { getLogger } = require('../../observability/index.js');
const { logField } = require('../../util/log_field.js');
const gateRegistry = require('../../consensus/gate_registry.js');
const STAKE_OWNERSHIP_CONSISTENCY =
    'stake_ownership_consistency_activation.STAKE_OWNERSHIP_CONSISTENCY_ACTIVATION';

function stakeOwnershipConsistencyActive(config, blockIndex){
    return gateRegistry.activeAt(STAKE_OWNERSHIP_CONSISTENCY,
        config['NETWORK'], config['COIN'], blockIndex, null);
}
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
 * XChain Platform Action - UNSTAKE
 *
 * Begins the unstaking cooldown for an active stake.
 *   v0 (capability): BTC-only; unwinds all rows for the pubkey (original + top-ups).
 *   v1 (contract):   any chain; scoped to a single (target, pubkey, tick) triple.
 *
 * FORMATS:
 *   v0 - VERSION|SIGNING_PUBKEY[|AMOUNT]                                    (capability stake, all rows for pubkey)
 *   v1 - VERSION|SIGNING_PUBKEY|TARGET_CONTRACT_INDEX|TICK[|AMOUNT]         (contract-targeted stake, per (target, tick))
 *
 * The trailing AMOUNT is OPTIONAL (gated by PARTIAL_UNSTAKE_COLLECT):
 * absent = full sweep (the historical behavior, byte-identical); present = move
 * only AMOUNT into cooldown, the residual stays staked via a synthetic re-stake
 * row that activates exactly when the swept rows deactivate. Below the flag-day
 * a present AMOUNT is ignored (a legacy node cannot see it, so ignoring is the
 * only rule the whole fleet agrees on pre-activation).
 *
 ********************************************************************/

// Wire-field validation and settlement, installed onto Unstake.prototype below
const validatePart = require('./validate.js');
const settlePart   = require('./settle.js');
const rotatedKeyJournalPart = require('./rotated_key_journal.js');

class Unstake {

    // Handle constructing a class instance
    constructor(action){
        this.actions   = action;
        this.config    = action.config;
        this.decoderDb = action.decoderDb;
        this.indexerDb = action.indexerDb;
        this.util      = action.util;
        this.mapper    = action.mapper;

        // Define list of known FORMATS
        this.formats = {};
        this.formats[0] = 'VERSION|SIGNING_PUBKEY|AMOUNT';                                   // capability unstake (AMOUNT optional)
        this.formats[1] = 'VERSION|SIGNING_PUBKEY|TARGET_CONTRACT_INDEX|TICK|AMOUNT';        // contract-targeted unstake (AMOUNT optional)
    }

    // Handle parsing the UNSTAKE transaction
    async parse(params, data, error){
        // Validate that format is known
        let format = data['FORMAT'];
        if(!error && (format===null || this.formats[format] === undefined))
            error = 'invalid: VERSION (unknown)';

        // v1 = contract-targeted unstake; dispatch to its own handler
        if(!error && format === 1){
            return await this.parseContractUnstake(params, data, error);
        }

        // Extract params (v0 capability unstake)
        data['SIGNING_PUBKEY'] = params[1];

        // Convert NUMBER fields from string value to number value
        if(!error)
            data = this.util.setNumberFormats(data);

        // Chain restriction, SIGNING_PUBKEY, stake ownership and sleep checks
        let totalAmount;
        ({ error, totalAmount } = await this.checkCapabilityStake(data, error));

        // Optional partial AMOUNT, gated by PARTIAL_UNSTAKE_COLLECT. A present-but-full
        // AMOUNT falls through with requestedAmount null so the
        // resulting state is byte-identical to the absent-amount form. Over-ask and
        // malformed amounts REJECT (never clamp). Below the flag-day the field is
        // never read, preserving the legacy ignore-extra-params behavior exactly.
        // (unstake/validate.js)
        let requestedAmount;
        ({ error, requestedAmount } = await this.readCapabilityPartialAmount(params, data, error, totalAmount));

        /*****************************************************************
         * Cooldown / Deactivation Calculation
         ****************************************************************/
        let staking         = this.config['STAKING'];
        let cooldownBlocks  = (staking && staking['COOLDOWN_BLOCKS'])         ? staking['COOLDOWN_BLOCKS']         : 1000;
        let activationDelay = (staking && staking['ACTIVATION_DELAY_BLOCKS']) ? staking['ACTIVATION_DELAY_BLOCKS'] : this.config['ACTIVATION_DELAY_BLOCKS'];
        data['COOLDOWN_END_BLOCK'] = parseInt(data['BLOCK_INDEX']) + cooldownBlocks;
        data['AMOUNT']             = (requestedAmount !== null) ? requestedAmount : totalAmount;

        // Determine final status
        let status = (error) ? error : 'valid';
        data['STATUS'] = status;

        // Print status message
        getLogger().info("\t UNSTAKE : pubkey=" + logField(String(data['SIGNING_PUBKEY']).substring(0, 16)) + '... : amount=' + this.util.logAmount(data['AMOUNT']) + ' : ' + logField(data['STATUS']));

        // Create record in unstakes table
        await this.indexerDb.createUnstake(data);

        // Deactivate the swept stake rows and re-stake any partial residual
        await this.sweepCapabilityStake(data, status, totalAmount, requestedAmount, activationDelay);

        // Store the SOURCE and GAS tick in addresses list, then post the ledger changes (unstake/settle.js)
        await this.postLedgerChanges(data, this.config['GAS']);
    }

    // UNSTAKE v0 checks: chain, SIGNING_PUBKEY, stake ownership, then sleep. totalAmount is
    // the pubkey's undeactivated stake ('0' when an earlier check already failed).
    async checkCapabilityStake(data, error){

        /*****************************************************************
         * Chain Restriction
         ****************************************************************/

        // UNSTAKE is BTC-only
        if(!error && data['COIN'] !== 'BTC')
            error = 'invalid: ACTION (BTC only)';

        /*****************************************************************
         * SIGNING_PUBKEY Validations
         ****************************************************************/

        // Verify SIGNING_PUBKEY is provided and is 64 hex characters (Ed25519) (unstake/validate.js)
        error = this.validateSigningPubkey(data, error);

        /*****************************************************************
         * Stake Existence Validations
         ****************************************************************/

        // Verify the pubkey has an active stake owned by SOURCE
        let totalAmount = '0';
        if(!error){
            // undeactivatedOnly: an UNSTAKE may only target stake that is not already
            // being unstaked. A second UNSTAKE inside the activation-delay window would
            // otherwise re-read the same still-"active" rows and write a duplicate
            // cooldown credit (a double-credit).
            let aggregate = await this.indexerDb.getActiveStakeByPubkey(data['SIGNING_PUBKEY'], data['BLOCK_INDEX'], {undeactivatedOnly: true});
            if(!aggregate){
                error = 'invalid: SIGNING_PUBKEY (no active stake or unstake already in progress)';
            } else {
                let sourceId = await this.indexerDb.getAddressId(data['SOURCE']);
                if(sourceId === null || Number(sourceId) !== Number(aggregate.source_id))
                    error = 'invalid: SOURCE (does not own this stake)';
                else
                    totalAmount = aggregate.amount;
            }
        }

        // Verify SOURCE is not sleeping
        if(!error && await this.indexerDb.isActionAllowed(data['SOURCE'], null, data['BLOCK_INDEX']) == false)
            error = 'invalid: SOURCE (sleeping)';

        return { error, totalAmount };
    }

    // UNSTAKE v0 writes on the valid path: deactivate every stake row for the pubkey and,
    // for a partial AMOUNT, re-stake the residual
    async sweepCapabilityStake(data, status, totalAmount, requestedAmount, activationDelay){

        // Mark all active stake rows for this pubkey with deactivation_block
        // (validator continues to participate for ACTIVATION_DELAY_BLOCKS blocks before being removed from active set)
        if(status === 'valid')
            await this.indexerDb.setStakeDeactivationByPubkey(
                data['SIGNING_PUBKEY'],
                parseInt(data['BLOCK_INDEX']) + activationDelay,
                parseInt(data['BLOCK_INDEX'])
            );

        // Partial unstake: re-stake the residual as a synthetic top-up row keyed by this
        // UNSTAKE's own action_index (unique in `stakes`; deleted with this block on
        // rollback, exactly like a real STAKE row). Its activation_block is the SAME
        // block the swept rows deactivate at, and active-set reads gate on
        // (activation_block <= blk AND deactivation_block > blk), so the residual takes
        // over the instant the old rows drop out: stake weight is continuous, with no
        // double-count window and no gap. During the handoff window a second UNSTAKE on
        // this pubkey rejects (the residual is still pending activation), matching the
        // existing full-unstake re-unstake guard.
        if(status === 'valid' && requestedAmount !== null){
            let residual = this.util.bcformat(this.util.bcsub(totalAmount, requestedAmount, 8), 8);
            await this.indexerDb.createStake({
                'STATUS':           'valid',
                'SOURCE':           data['SOURCE'],
                'SIGNING_PUBKEY':   data['SIGNING_PUBKEY'],
                'ACTION_INDEX':     data['ACTION_INDEX'],
                'VERSION':          2,
                'AMOUNT':           residual,
                'BLOCK_INDEX':      data['BLOCK_INDEX'],
                'ACTIVATION_BLOCK': parseInt(data['BLOCK_INDEX']) + activationDelay
            });
        }

    }

    // UNSTAKE v1: contract-targeted unstake. Writes to contract_unstakes table,
    // sets deactivation_block on the matching contract_stakes rows, uses the contract's
    // own cooldown_blocks (vs. the global 1000 used for capability staking).
    async parseContractUnstake(params, data, error){
        // Extract params
        data['SIGNING_PUBKEY']        = params[1];
        data['TARGET_CONTRACT_INDEX'] = params[2];
        data['TICK']                  = params[3];

        // Convert NUMBER fields from string value to number value
        if(!error)
            data = this.util.setNumberFormats(data);

        // Verify SIGNING_PUBKEY, then the (target, tick) fields (unstake/validate.js)
        error = this.validateSigningPubkey(data, error);
        error = await this.validateContractTarget(data, error);

        // Load the stakeable target contract and SOURCE's undeactivated stake on it, then check sleep
        let contractInfo, contractStake, totalAmount, sourceId;
        ({ error, contractInfo, contractStake, totalAmount, sourceId } =
            await this.findContractStake(data, error));

        // Optional partial AMOUNT, gated by PARTIAL_UNSTAKE_COLLECT. Same
        // semantics as the v0 lane; precision is bounded by the staked token's own
        // decimals (mirroring STAKE v3's AMOUNT validation), and a present-but-full
        // amount falls through as a full sweep for byte-identity with the absent form.
        // (unstake/validate.js)
        let requestedAmount, tickDecimals;
        ({ error, requestedAmount, tickDecimals } = await this.readContractPartialAmount(params, data, error, totalAmount));

        let activationDelay = this.activationDelay();
        data['AMOUNT']             = (requestedAmount !== null) ? requestedAmount : totalAmount;

        // The target contract's own cooldown, under UNSTAKE_CONTRACT_COOLDOWN_STRICT
        error = await this.resolveContractCooldown(data, error, contractInfo);

        let status = (error) ? error : 'valid';
        data['STATUS'] = status;

        // Print status message
        getLogger().info("\t UNSTAKE v1 : pubkey=" + logField(String(data['SIGNING_PUBKEY']).substring(0, 16)) +
            '... : target=' + logField(data['TARGET_CONTRACT_INDEX']) +
            ' : tick=' + logField(data['TICK']) +
            ' : amount=' + logField(data['AMOUNT']) +
            ' : ' + logField(data['STATUS']));

        // Write the contract_unstakes row
        await this.indexerDb.createContractUnstake(data);

        // Deactivate the swept contract_stakes rows and re-stake any partial residual
        if(status === 'valid')
            await this.sweepContractStake(data, totalAmount, requestedAmount,
                tickDecimals, activationDelay, sourceId);

        if(status === 'valid')
            await this.retireUnbackedContractDelegation(data, sourceId, activationDelay);

        await this.journalRotatedContractRows(data, status, contractStake, requestedAmount !== null);

        // Tickers/addresses tracking (no credits/debits at unstake time; funds are released by block-end sweep)
        // (unstake/settle.js)
        await this.postLedgerChanges(data, data['TICK']);
    }

    // UNSTAKE v1 lookups: the stakeable target contract, SOURCE's undeactivated stake on
    // (target, pubkey, tick), then sleep. totalAmount stays '0' when a lookup fails.
    async findContractStake(data, error){

        // Load the contract to fetch its cooldown_blocks
        let contractInfo = null;
        if(!error){
            contractInfo = await this.indexerDb.getContract(data['TARGET_CONTRACT_INDEX']);
            if(!contractInfo){
                error = 'invalid: TARGET_CONTRACT_INDEX (unknown)';
            } else if(contractInfo.cooldown_blocks === null || contractInfo.cooldown_blocks === undefined){
                error = 'invalid: TARGET_CONTRACT_INDEX (contract is not stakeable)';
            }
        }

        // Verify the (target, pubkey, tick) has an active contract-stake owned by SOURCE
        let contractStake = null;
        let totalAmount = '0';
        let sourceId = null;
        let sourceScoped = stakeOwnershipConsistencyActive(this.config, data['BLOCK_INDEX']);
        if(!error){
            contractStake = await this.indexerDb.getActiveContractStakeByPubkey(
                data['TARGET_CONTRACT_INDEX'], data['SIGNING_PUBKEY'], data['TICK'], data['BLOCK_INDEX'], {undeactivatedOnly: true}
            );
            if(!contractStake){
                error = 'invalid: SIGNING_PUBKEY (no active stake on contract for this tick)';
            } else {
                sourceId = await this.indexerDb.getAddressId(data['SOURCE']);
                if(sourceScoped && sourceId !== null)
                    contractStake = await this.indexerDb.getActiveContractStakeByPubkey(
                        data['TARGET_CONTRACT_INDEX'], data['SIGNING_PUBKEY'], data['TICK'],
                        data['BLOCK_INDEX'], { undeactivatedOnly: true, sourceId: sourceId });
                if(sourceId === null || !contractStake ||
                   Number(sourceId) !== Number(contractStake.source_id))
                    error = 'invalid: SOURCE (does not own this stake)';
                else
                    totalAmount = contractStake.amount;
            }
        }

        // Verify SOURCE is not sleeping
        if(!error && await this.indexerDb.isActionAllowed(data['SOURCE'], null, data['BLOCK_INDEX']) == false)
            error = 'invalid: SOURCE (sleeping)';

        return { error, contractInfo, contractStake, totalAmount, sourceId };
    }

    // UNSTAKE v1 cooldown: sets COOLDOWN_END_BLOCK and returns the error, which the strict
    // path may set when the contract's own cooldown is not a positive integer
    async resolveContractCooldown(data, error, contractInfo){

        // Gated by UNSTAKE_CONTRACT_COOLDOWN_STRICT: the cooldown is the target contract's own
        // validated stake parameter (DEPLOY enforces an integer in [1,100000]). The legacy
        // ternary fell back to the capability global 1000 whenever the contract cooldown_blocks
        // was falsy, a dead branch on the valid path (the checks above already reject a
        // null/non-stakeable cooldown) that nonetheless fired on every error path (unknown
        // target / not-stakeable / no-active-stake), persisting a phantom BLOCK_INDEX+1000
        // cooldown_end_block into the invalid contract_unstakes row (a replicated,
        // state_hash-covered column). At/after the flag-day: reject a non-positive-integer
        // contract cooldown outright (which closes the latent cross-file trap) and compute
        // COOLDOWN_END_BLOCK only on the valid path, leaving error rows at 0. The valid-path
        // value is unchanged. Below it: byte-identical to the legacy ternary so a from-genesis
        // replay, or a heterogeneous fleet, reproduces the historic phantom-1000 error-row
        // values.
        if(await this.actions.protocolChanges.isEnabled('UNSTAKE_CONTRACT_COOLDOWN_STRICT', data['BLOCK_INDEX'])){
            if(!error){
                let cb = Number(contractInfo.cooldown_blocks);
                if(!Number.isInteger(cb) || cb < 1)
                    error = 'invalid: TARGET_CONTRACT_INDEX (contract cooldown invalid)';
            }
            data['COOLDOWN_END_BLOCK'] = (!error) ? (parseInt(data['BLOCK_INDEX']) + Number(contractInfo.cooldown_blocks)) : 0;
        } else {
            let cooldownBlocks = (contractInfo && contractInfo.cooldown_blocks) ? Number(contractInfo.cooldown_blocks) : 1000;
            data['COOLDOWN_END_BLOCK'] = parseInt(data['BLOCK_INDEX']) + cooldownBlocks;
        }
        return error;
    }

    // UNSTAKE v1 writes on the valid path: deactivate the (target, pubkey, tick) stake rows
    // and, for a partial AMOUNT, re-stake the residual
    async sweepContractStake(data, totalAmount, requestedAmount, tickDecimals, activationDelay, sourceId){

        // Mark the same owner rows used by the gated aggregate with deactivation_block.
        await this.indexerDb.setContractStakeDeactivationByPubkey(
            data['TARGET_CONTRACT_INDEX'],
            data['SIGNING_PUBKEY'],
            data['TICK'],
            parseInt(data['BLOCK_INDEX']) + activationDelay,
            parseInt(data['BLOCK_INDEX']),
            stakeOwnershipConsistencyActive(this.config, data['BLOCK_INDEX']) ? sourceId : null
        );

        // Partial unstake: re-stake the residual as a synthetic row keyed by this
        // UNSTAKE's own action_index, activating exactly when the swept rows
        // deactivate (see the v0 lane comment for the continuity/rollback argument).
        if(requestedAmount !== null){
            let residual = this.util.bcformat(this.util.bcsub(totalAmount, requestedAmount, tickDecimals), tickDecimals);
            await this.indexerDb.createContractStake({
                'STATUS':                'valid',
                'SOURCE':                data['SOURCE'],
                'SIGNING_PUBKEY':        data['SIGNING_PUBKEY'],
                'TARGET_CONTRACT_INDEX': data['TARGET_CONTRACT_INDEX'],
                'TICK':                  data['TICK'],
                'ACTION_INDEX':          data['ACTION_INDEX'],
                'VERSION':               3,
                'AMOUNT':                residual,
                'BLOCK_INDEX':           data['BLOCK_INDEX'],
                'ACTIVATION_BLOCK':      parseInt(data['BLOCK_INDEX']) + activationDelay
            });
        }
    }
}

// Install the parts from unstake/ NON-ENUMERABLE, the shape the class body they came from
// produced: the parse methods reach them as this.<method>, suites can stub them through
// Unstake.prototype, and for-in over a handler stays empty. Same install as db/index.js uses
// for its query mixins.
for(const part of [validatePart, settlePart, rotatedKeyJournalPart]){
    const descriptors = Object.getOwnPropertyDescriptors(part);
    for(const key of Reflect.ownKeys(descriptors)) descriptors[key].enumerable = false;
    Object.defineProperties(Unstake.prototype, descriptors);
}

module.exports = Unstake;
