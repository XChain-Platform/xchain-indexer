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
 * ISSUE source guard: from the ADDRESS_CONTROLLER_FULL_CONTROL gate, the owner's own address
 * controller approves what an ISSUE on an EXISTING token gives up. MINT_SUPPLY creates and
 * may hand over fresh supply (class `mint`), and TRANSFER deeds the token over (class
 * `ownership`). The ISSUE that first creates a token gives up nothing SOURCE already held,
 * so it is not asked about, and neither is any edit that does neither of the two.
 *
 * Runs with `this` bound to the Issue handler (./settle.js calls it as fn.call(this, ctx)).
 *
 ********************************************************************/

'use strict';

// The address that owns the token once this ISSUE settles.
function nextOwner(data){
    return (!this.util.isNull(data['TRANSFER'])) ? data['TRANSFER'] : data['SOURCE'];
}

// The one or two moves this ISSUE makes, in the order settlement applies them after the fee.
function sourceMoves(data){
    let moves = [];
    if(!this.util.isNull(data['MINT_SUPPLY']) && this.util.bcgt(data['MINT_SUPPLY'], 0))
        moves.push({
            actionType: 'ISSUE_MINT_SUPPLY', actionClass: 'mint', amount: data['MINT_SUPPLY'],
            to: this.util.isNull(data['TRANSFER_SUPPLY']) ? data['SOURCE'] : data['TRANSFER_SUPPLY']
        });
    let owner = nextOwner.call(this, data);
    if(owner !== data['SOURCE'])
        moves.push({ actionType: 'ISSUE_TRANSFER', actionClass: 'ownership', amount: '', to: owner });
    return moves;
}

// Sets ctx.error on a refusal, and otherwise ctx.guardFee to the guard gas both runs metered.
// Both runs share leg 0, so a refused deed-over also undoes what the mint guard committed.
async function guardSourceOutflow(ctx){
    let { data, tokenInfo, balances } = ctx;
    ctx.guardFee = 0;
    if(ctx.error || !tokenInfo || data['IS_GENESIS'])
        return;
    for(let move of sourceMoves.call(this, data)){
        let result = await this.util.maybeRunFullControlAddressGuard(this.actions, this.indexerDb, Object.assign({
            tick: data['TICK'], from: data['SOURCE'], data: data,
            gasBalances: balances, priorGuardFee: ctx.guardFee
        }, move));
        if(result.error){
            ctx.error = 'invalid: ' + result.error;
            ctx.guardFee = 0;
            return;
        }
        ctx.guardFee = this.util.bcadd(ctx.guardFee, result.guardFee, 8);
    }
}

module.exports = { guardSourceOutflow, nextOwner };
