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
 * The XCHAIN fee lane: from which height a chain takes the protocol fee from an
 * XCHAIN balance, whether XCHAIN exists on it, and where a destroyed fee goes.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('./gate_registry.js');
const { ESCROW_CHAIN: ORIGIN_CHAIN } = require('./bridge_checkpoint_check/reasons.js');

const GATE = 'xchain_fee_mode_all_chains_activation.XCHAIN_FEE_MODE_ALL_CHAINS_ACTIVATION';

// Set on an action's data once the chain is known to hold no XCHAIN. A symbol, so it is never
// read from the wire, never stored and never serialized, and still follows a shallow copy.
const TOKEN_ABSENT = Symbol('xchainFeeTokenAbsent');

// Fee debits that destroy XCHAIN, by the ledger tuple itself: tuples keep their three fields.
const destroyedFees = new WeakSet();

function chainOf(config, data){
    return config['COIN'] || (data && data['COIN']);
}

/** @returns {boolean} true when the fee lane is open on this chain at the action's block. */
function active(config, data){
    if(!data) return false;
    return gateRegistry.activeAt(GATE, config['NETWORK'], chainOf(config, data), data['BLOCK_INDEX'], null);
}

// XCHAIN is issued on its origin chain, so only the other chains can be without it.
function mirrors(config, data){
    return active(config, data) && chainOf(config, data) !== ORIGIN_CHAIN;
}

/** Records whether the GAS token exists for this action; `tokenInfo` is a getTokenInfo answer. */
function noteFeeToken(config, data, tokenInfo){
    if(!mirrors(config, data)) return;
    if(tokenInfo) delete data[TOKEN_ABSENT];
    else data[TOKEN_ABSENT] = true;
}

/** Reads whether the GAS token exists at this action, without interning its ticker. */
async function readFeeToken(config, db, data, tickId){
    if(data['IS_EMISSION'] || data['IS_GENESIS'] || !mirrors(config, data)) return;
    let absent = tickId === null || tickId === undefined;
    noteFeeToken(config, data, absent ? null : await db.getTokenInfo(
        config['GAS'], data['BLOCK_INDEX'], data['ACTION_INDEX'], { supply: false }));
}

/** @returns {boolean} true when this action's fee may come from its source's XCHAIN balance. */
function payable(config, data){
    return active(config, data) && data[TOKEN_ABSENT] !== true;
}

/**
 * The balances a guard's gas is capped at when the guard runs before the fee is taken. Off the
 * origin chain nothing is reserved, so an XCHAIN-paid fee the source can cover is set aside first
 * and the guard gas takes only what is left. Returns `balances` itself wherever that does not apply.
 */
function guardBalances(util, config, data, fees, balances){
    if(!mirrors(config, data) || !util.bcgt(fees['AMOUNT'], 0)) return balances;
    if(util.detectFeePaymentMode(data, null, data['TX_OUTPUTS']) !== 'xchain') return balances;
    if(!util.hasBalance(balances, fees['TICK_ID'], fees['AMOUNT'])) return balances;
    return util.debitBalances(Object.assign({}, balances), fees['TICK_ID'], fees['AMOUNT']);
}

/** Marks one [tick, amount, address] debit as a destroyed fee and returns it. */
function destroyedFee(debit){
    destroyedFees.add(debit);
    return debit;
}

/**
 * The credits of one ledger write, plus what its destroyed fees owe the burn address. XCHAIN off
 * its origin chain mirrors coins locked there, so destroying it would strand the locked amount.
 */
function withBurnCredits(util, config, data, credits, debits){
    if(!mirrors(config, data)) return credits;
    let burned = (debits || []).filter((debit) => destroyedFees.has(debit) && util.bcgt(debit[1], 0));
    if(burned.length === 0) return credits;
    let burn = config['ADDRESS'] && config['ADDRESS']['BURN'];
    if(!burn) throw new Error('ADDRESS.BURN is not configured on ' + chainOf(config, data));
    for(let [tick] of burned) util.addAddressTicker(burn, tick);
    return (credits || []).concat(burned.map(([tick, amount]) => [tick, amount, burn]));
}

/** @returns {number|null} the first height the lane is open at on this chain, null while unset. */
function startHeight(config){
    let table = gateRegistry.registry.get(GATE);
    let own = config['COIN'] + ':' + config['NETWORK'];
    let height = Object.prototype.hasOwnProperty.call(table, own) ? table[own] : table[config['NETWORK']];
    return (typeof height === 'number' && height < gateRegistry.UNARMED) ? height : null;
}

module.exports = { GATE, active, payable, mirrors, noteFeeToken, readFeeToken, guardBalances, destroyedFee, withBurnCredits, startHeight };
