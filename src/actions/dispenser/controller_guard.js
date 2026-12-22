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
 * DISPENSER handler part: the CONTROLLER GUARD.
 *
 * The bound contract veto on opening a dispenser that sells a controller-bound
 * token, and the guard gas it reserves. Moved whole out of parse(), comments and
 * the KNOWN GAP note included.
 *
 ********************************************************************/

'use strict';

// Installed onto Dispenser.prototype by index.js; each method runs with `this`
// bound to the handler, exactly as the inline code it was.
module.exports = {

    // Sets ctx.guardFee, which settlement bills to SOURCE in GAS.
    async runControllerGuard(ctx){
    let { data, error, format, isOwnershipGive, giveTokenInfo, balances, dispenserInfo } = ctx;

        // Controller-bound GIVE token: the bound contract's `guard` must approve
        // opening a dispenser that sells this token before it opens. This guard is
        // VETO-ONLY at create: only result.error and result.guardFee are consumed
        // below. runControllerGuard still validates any returned payoutLegs, so a
        // malformed or over-cap set arrives here as result.error and denies the
        // dispenser; only a valid set is discarded unapplied.
        // SOURCE pays the bounded guard gas (reserved up front).
        //
        // KNOWN GAP: unlike ORDER and SWAP sales of a controller-bound token
        // (which persist payout_legs at create and apply the royalty split at match
        // time via applyProceedsSplit), DISPENSER sales apply NO royalty/proceeds
        // split. dispense/ has no royalty path: it credits the give token to the
        // buyer directly, and dispense proceeds are native coin paid directly
        // on-chain. So a controller cannot veto or take a cut per buy at dispense
        // time. Honoring the royalty split for dispenser sales would need
        // dedicated design for a per-buy split/veto over native-coin proceeds; it is
        // NOT implemented today. Do not read this comment as an enforced invariant.
        let guardFee = 0;

        // A refill (format-2 edit that tops up GIVE_ESCROW) moves more of the bound
        // token into escrow, so from the DISPENSER_REFILL activation it consults the
        // same `trade` controller as the create. Below it the refill is unguarded,
        // byte-identically. The row is registered; mainnet stays UNARMED until the
        // operator arms it, while testnet and regtest are already armed.
        let isRefill = format==2 && dispenserInfo && giveTokenInfo &&
                       !this.util.isNull(data['GIVE_ESCROW']) && this.util.bcgt(data['GIVE_ESCROW'], 0);
        if(!error && isRefill && await this.actions.protocolChanges.isEnabled('DISPENSER_REFILL', data['BLOCK_INDEX'])){
            let gasInfo = await this.indexerDb.getTokenInfo(this.config['GAS'], data['BLOCK_INDEX'], data['ACTION_INDEX'], { supply: false });
            let result  = await this.util.maybeRunControllerGuard(this.actions, this.indexerDb, {
                actionType:   'DISPENSER_REFILL',
                tick:         dispenserInfo['GIVE_TICK'],
                from:         data['SOURCE'],
                to:           '',
                amount:       data['GIVE_ESCROW'],
                price:        dispenserInfo['GET_AMOUNT'],
                proceedsTick: dispenserInfo['GET_TICK'],
                data:         data,
                gasInfo:      gasInfo,
                gasBalances:  balances
            });
            if(result.error)
                error = 'invalid: ' + result.error;
            else {
                guardFee = result.guardFee;
                let address = await this.util.maybeRunFullControlAddressGuard(this.actions, this.indexerDb, {
                    actionType: 'DISPENSER_REFILL', actionClass: 'trade',
                    tick: dispenserInfo['GIVE_TICK'], from: data['SOURCE'], to: '',
                    amount: data['GIVE_ESCROW'], price: dispenserInfo['GET_AMOUNT'],
                    proceedsTick: dispenserInfo['GET_TICK'], data: data, gasInfo: gasInfo,
                    gasBalances: balances, priorGuardFee: guardFee
                });
                if(address.error)
                    error = 'invalid: ' + address.error;
                else
                    guardFee = this.util.bcadd(guardFee, address.guardFee, 8);
            }
        }

        if(!error && format==0 && giveTokenInfo){
            let gasInfo = await this.indexerDb.getTokenInfo(this.config['GAS'], data['BLOCK_INDEX'], data['ACTION_INDEX'], { supply: false });
            let result  = await this.util.maybeRunControllerGuard(this.actions, this.indexerDb, {
                actionType:   'DISPENSER_CREATE',
                tick:         data['GIVE_TICK'],
                from:         data['SOURCE'],
                to:           '',
                amount:       isOwnershipGive ? '' : data['GIVE_ESCROW'],
                price:        data['GET_AMOUNT'],
                proceedsTick: data['GET_TICK'],
                data:         data,
                gasInfo:      gasInfo,
                gasBalances:  balances
            });
            if(result.error)
                error = 'invalid: ' + result.error;
            else {
                guardFee = result.guardFee;
                let address = await this.util.maybeRunFullControlAddressGuard(this.actions, this.indexerDb, {
                    actionType: 'DISPENSER_CREATE', actionClass: 'trade', tick: data['GIVE_TICK'],
                    from: data['SOURCE'], to: '', amount: isOwnershipGive ? '' : data['GIVE_ESCROW'],
                    price: data['GET_AMOUNT'], proceedsTick: data['GET_TICK'], data: data,
                    gasInfo: gasInfo, gasBalances: balances, priorGuardFee: guardFee
                });
                if(address.error)
                    error = 'invalid: ' + address.error;
                else
                    guardFee = this.util.bcadd(guardFee, address.guardFee, 8);
            }
        }

    ctx.data = data;
    ctx.error = error;
    ctx.guardFee = guardFee;
    },
};

