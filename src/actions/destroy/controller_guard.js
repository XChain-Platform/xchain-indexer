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
 * DESTROY controller guard: the GAS context a controlled burn is billed against, and
 * the per-leg guard run that may deny a burn of a controller-bound token.
 *
 * Runs with `this` bound to the Destroy handler (./index.js calls each as
 * fn.call(this, ...)).
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../consensus/gate_registry');

// Controller-bound token gas context. A DESTROY of a token whose `burn` class is bound to a
// controller runs that contract's `guard` before the burn settles; the SOURCE pays the
// (bounded) guard gas. Load the SOURCE's GAS balance once so a multi-destroy debits it
// cumulatively across controlled legs (maybeRunControllerGuard reserves the ceiling).
// The returned object is shared by every leg: a valid controlled leg lowers its
// gasBalances (see ./settle.js) so the next leg's guard sees the spend.
async function loadGasContext(data){
    let gasTick     = this.config['GAS'];
    let gasInfo     = await this.indexerDb.getTokenInfo(gasTick, data['BLOCK_INDEX'], data['ACTION_INDEX'], { supply: false });
    let gasBalances = await this.indexerDb.getAddressBalances(data['SOURCE'], gasInfo ? gasInfo['TICK_ID'] : null, data['BLOCK_INDEX'], data['ACTION_INDEX']);
    const singleView = gateRegistry.activeAt('guard_gas_single_view_activation.GUARD_GAS_SINGLE_VIEW_ACTIVATION',
        this.config['NETWORK'], this.config['COIN'], Number(data['BLOCK_INDEX']), null);
    let gasHeld     = heldGas.call(this, gasBalances, gasInfo);
    return { gasTick, gasInfo, gasBalances, singleView, gasHeld };
}

// The GAS amount one balances view holds, '0' when it carries none.
function heldGas(balances, gasInfo){
    let held = (balances && gasInfo) ? balances[gasInfo['TICK_ID']] : null;
    return this.util.isNull(held) ? '0' : String(held);
}

// The GAS left after every earlier leg. ctx.balances carries the burned amounts and
// gas.gasBalances the billed guard gas, so what each view has lost since the action began
// comes off the opening balance together, whichever view a fee was taken from.
function remainingGas(gas, ctx){
    let burnedView = heldGas.call(this, ctx.balances, gas.gasInfo);
    let billedView = heldGas.call(this, gas.gasBalances, gas.gasInfo);
    return this.util.bcsub(this.util.bcadd(burnedView, billedView, 18), gas.gasHeld, 18);
}

// SOURCE's own `burn` address controller for one leg, from the full-control gate. Returns
// { error, guardFee } in the shape the token guard returns.
async function runLegAddressGuard(destroy, tokenInfo, idx, gas, ctx, priorGuardFee){
    if(!(await this.util.isFullControlActive(this.actions, destroy)))
        return { error: null, guardFee: 0 };
    let isGasLeg = !!(gas.gasInfo && String(gas.gasInfo['TICK_ID']) === String(tokenInfo['TICK_ID']));
    let gasSpend = isGasLeg ? destroy['AMOUNT'] : 0;
    // The sums below throw on text they cannot parse, so refuse such an amount first.
    if(!this.util.bcparses(gasSpend))
        return { error: 'AMOUNT (format)', guardFee: 0 };
    let remaining = remainingGas.call(this, gas, ctx);
    // A GAS burn has to fit in what the earlier legs' guard gas left behind.
    if(isGasLeg && this.util.bcgt(this.util.bcadd(gasSpend, priorGuardFee, 18), remaining))
        return { error: 'insufficient funds', guardFee: 0 };
    return await this.util.maybeRunFullControlAddressGuard(this.actions, this.indexerDb, {
        actionType: 'DESTROY', actionClass: 'burn', tick: destroy['TICK'],
        from: destroy['SOURCE'], to: '', amount: destroy['AMOUNT'], data: destroy,
        gasInfo: gas.gasInfo, gasBalances: gas.gasInfo ? { [gas.gasInfo['TICK_ID']]: remaining } : {},
        gasSpend: gasSpend, priorGuardFee: priorGuardFee, seq: parseInt(idx) || 0
    });
}

// Run the `burn`-class controller guard for one leg, when its token is bound. Returns
// the verdict after the guard and the gas it spent (0 for an uncontrolled token).
async function runLegGuard(destroy, tokenInfo, idx, gas, error, ctx){
    // Guard gas fee billed to SOURCE for this leg (0 = uncontrolled token)
    let guardFee = 0;

    // Controller-bound token: the token's `burn` controller must approve destroying it.
    if(!error && tokenInfo){
        let balances = gas.singleView ? ctx.balances : gas.gasBalances;
        if(gas.singleView && gas.gasInfo && String(gas.gasInfo['TICK_ID']) === String(tokenInfo['TICK_ID'])){
            // The debit throws on text it cannot parse, so refuse such an amount first.
            if(!this.util.bcparses(destroy['AMOUNT']))
                return { error: 'invalid: AMOUNT (format)', guardFee: 0 };
            balances = this.util.debitBalances(Object.assign({}, balances), tokenInfo['TICK_ID'], destroy['AMOUNT']);
        }
        let result = await this.util.maybeRunControllerGuard(this.actions, this.indexerDb, {
            actionType:  'DESTROY',
            tick:        destroy['TICK'],
            from:        destroy['SOURCE'],
            to:          '',
            amount:      destroy['AMOUNT'],
            data:        destroy,
            gasInfo:     gas.gasInfo,
            gasBalances: balances,
            seq:         parseInt(idx) || 0
        });
        if(result.error)
            error = 'invalid: ' + result.error;
        else {
            guardFee = result.guardFee;
            let address = await runLegAddressGuard.call(this, destroy, tokenInfo, idx, gas, ctx, guardFee);
            if(address.error)
                error = 'invalid: ' + address.error;
            else
                guardFee = this.util.bcadd(guardFee, address.guardFee, 8);
        }
    }

    return { error, guardFee };
}

module.exports = { loadGasContext, runLegGuard };
