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
 * SWAP validity checks, in the order parse() runs them: coins and ticks,
 * amount and field formats, token ownership escrow, the general SOURCE,
 * MEMO and SWAP_ACTION_INDEX checks, the ALLOW_LIST / BLOCK_LIST fields,
 * and the GIVE_AMOUNT balance reservation. Each keeps the first verdict
 * already reached and only looks further while there is none.
 *
 ********************************************************************/

const marketExpiration = require('../../db/market_expiration');
const gateRegistry = require('../../consensus/gate_registry');
const { remoteTokenAcceptError } = require('../cross_chain_remote_token');

const MAKER_POLICY_ADMISSION_KEY = 'order_swap_maker_policy_admission.ORDER_SWAP_MAKER_POLICY_ADMISSION';
const PAYOUT_POLICY_KEY = 'order_swap_payout_policy_activation.ORDER_SWAP_PAYOUT_POLICY_PER_TOKEN';
const SAME_TOKEN_REFUSAL_KEY = 'same_token_offer_refusal_activation.SAME_TOKEN_OFFER_REFUSAL_ACTIVATION';
const POSITIVE_BALANCE_AMOUNTS_KEY = 'swap_positive_balance_amounts_activation.SWAP_POSITIVE_BALANCE_AMOUNTS_ACTIVATION';

// Coins and ticks: both COIN networks supported, GIVE on this network, the GIVE tick
// known, cross-chain enabled, and a local GET tick known.
function validateTickAndCoin(handler, st){
    let { format, data, isCrossChain, crossChainEnabled, giveTokenInfo, getTokenInfo } = st;
    let error = st.error;

    // Validate GIVE_COIN is valid
    if(!error && format==0 && !handler.config['COINS'].includes(data['GIVE_COIN']))
        error = 'invalid: GIVE_COIN (unsupported COIN network)';

    // Validate GET_COIN is valid
    if(!error && format==0 && !handler.config['COINS'].includes(data['GET_COIN']))
        error = 'invalid: GET_COIN (unsupported COIN network)';

    // validate GIVE_COIN network is current COIN network
    if(!error && format==0 && handler.config['COIN']!=data['GIVE_COIN'])
        error = "invalid: GIVE_COIN (network)";

    // Validate GIVE_TICK exists
    if(!error && format==0 && !giveTokenInfo)
        error = 'invalid: GIVE_TICK (unknown)';

    // Cross-chain swaps require the CROSS_CHAIN_DEX protocol change to be active
    if(!error && isCrossChain && !crossChainEnabled)
        error = 'invalid: GET_COIN (cross-chain not enabled)';

    // Validate GET_TICK exists (local validation only; a cross-chain GET_TICK is
    // validated by the xchain-hub federation, so skip the local existence check)
    if(!error && format==0 && !isCrossChain && !getTokenInfo)
        error = 'invalid: GET_TICK (unknown)';

    // Refuse a same-chain offer whose two spellings resolve to the same token id.
    if(!error && format==0 && !isCrossChain && giveTokenInfo && getTokenInfo &&
       String(giveTokenInfo['TICK_ID']) === String(getTokenInfo['TICK_ID']) &&
       gateRegistry.activeAt(SAME_TOKEN_REFUSAL_KEY, handler.config['NETWORK'],
           handler.config['COIN'], data['BLOCK_INDEX'], null))
        error = 'invalid: cannot trade a token for itself';

    st.error = error;
}

// Formats: GIVE_AMOUNT and GET_AMOUNT against their token decimals, a positive local
// balance ask, GET_ADDRESS presence and shape, and a representable EXPIRATION.
function validateFormats(handler, st){
    let { format, data, isCrossChain, isOwnershipGet, giveTokenInfo, getTokenInfo } = st;
    let error = st.error;

    // Verify GIVE_AMOUNT format
    if(!error && format==0 && !handler.util.isNull(data['GIVE_AMOUNT']) && giveTokenInfo && !handler.util.isValidAmountFormat(giveTokenInfo['DECIMALS'], data['GIVE_AMOUNT'], data['BLOCK_TIME']))
        error = "invalid: GIVE_AMOUNT (format)";

    // Verify GET_AMOUNT format
    if(!error && format==0 && !handler.util.isNull(data['GET_AMOUNT']) && getTokenInfo && !handler.util.isValidAmountFormat(getTokenInfo['DECIMALS'], data['GET_AMOUNT'], data['BLOCK_TIME']))
        error = "invalid: GET_AMOUNT (format)";

    // A same-chain balance maker must ask for a positive amount. Ownership GET sides
    // remain empty, and the hub remains responsible for a cross-chain GET amount.
    if(!error && format==0 && !isCrossChain && !isOwnershipGet &&
       gateRegistry.activeAt(POSITIVE_BALANCE_AMOUNTS_KEY, handler.config['NETWORK'],
           handler.config['COIN'], data['BLOCK_INDEX'], null) &&
       !handler.util.bcgt(data['GET_AMOUNT'], 0))
        error = "invalid: GET_AMOUNT (must be positive)";

    // Verify GET_ADDRESS is given if COIN network differs from GET_COIN network
    if(!error && format==0 && handler.config['COIN']!=data['GET_COIN'] && handler.util.isNull(data['GET_ADDRESS']))
        error = "invalid: GET_ADDRESS";

    // Verify GET_ADDRESS is valid for the given GET_COIN network
    if(!error && format==0 && !handler.util.isNull(data['GET_ADDRESS']) && !handler.util.isCryptoAddress(data['GET_ADDRESS'], data['GET_COIN']))
        error = "invalid: GET_ADDRESS (format)";

    // Validate that EXPIRATION is an integer
    if(!error && !handler.util.isNull(data['EXPIRATION']) && (!handler.util.isNumeric(data['EXPIRATION']) || !handler.util.isInteger(data['EXPIRATION'])))
        error = "invalid: EXPIRATION (format)";

    // Reject an EXPIRATION the expiration column cannot represent. Without this a
    // payload that is otherwise VALID normalizes to expiration NULL for storage, i.e.
    // an escrow that never expires, which is a worse outcome than rejecting it.
    if(!error && !handler.util.isNull(data['EXPIRATION']) &&
       handler.util.exceedsUnsignedColumn(data['EXPIRATION'], handler.config['INTEGER_FIELDS']['EXPIRATION']))
        error = "invalid: EXPIRATION (format)";

    // Reject a hexadecimal, binary or octal EXPIRATION. It passes the integer check above and
    // the expiry comparison reads it as a number, but the swaps and swap_edits rows bind it as
    // written and a strict session refuses it, so every such action halted the block whatever
    // its verdict and none is in any history.
    if(!error && handler.util.keepsPrefixedSpelling(data['EXPIRATION'], handler.config['INTEGER_FIELDS']['EXPIRATION']))
        error = "invalid: EXPIRATION (format)";

    st.error = error;
}

// Token ownership escrow (format 0 only): the flags are 0 or 1, a seller of ownership
// owns an unescrowed known tick, and a bidder for ownership names a known local tick.
async function validateOwnership(handler, st){
    let { format, data, isOwnershipGive, isOwnershipGet, giveTokenInfo, getTokenInfo } = st;
    let error = st.error;

    // GIVE_OWNERSHIP / GET_OWNERSHIP must be 0 or 1
    if(!error && format==0 && ![0,1].includes(data['GIVE_OWNERSHIP']))
        error = "invalid: GIVE_OWNERSHIP (format)";
    // Verify GET_OWNERSHIP is 0 or 1
    if(!error && format==0 && ![0,1].includes(data['GET_OWNERSHIP']))
        error = "invalid: GET_OWNERSHIP (format)";

    // Selling ownership: GIVE_AMOUNT must be empty, GIVE_TICK must be a known tick,
    // SOURCE must currently own it, and the tick's ownership must not already be escrowed.
    if(!error && isOwnershipGive){
        if(!handler.util.isNull(data['GIVE_AMOUNT']))
            error = "invalid: GIVE_AMOUNT (must be empty when GIVE_OWNERSHIP=1)";
        else if(!giveTokenInfo)
            error = "invalid: GIVE_TICK (unknown)";
        else if(giveTokenInfo['OWNER'] != data['SOURCE'])
            error = "invalid: SOURCE (not GIVE_TICK owner)";
        else if(await handler.indexerDb.isOwnershipEscrowed(data['GIVE_TICK']))
            error = "invalid: GIVE_TICK (ownership already escrowed)";
    }

    // Bidding for ownership: GET_AMOUNT must be empty. GET_TICK existence is only verifiable
    // on the current chain; cross-chain GET_TICK validation lives in xchain-hub.
    if(!error && isOwnershipGet){
        if(!handler.util.isNull(data['GET_AMOUNT']))
            error = "invalid: GET_AMOUNT (must be empty when GET_OWNERSHIP=1)";
        else if(data['GET_COIN']==handler.config['COIN'] && !getTokenInfo)
            error = "invalid: GET_TICK (unknown)";
    }

    st.error = error;
}

// General checks: SOURCE and TICK awake, MEMO free of delimiters and short enough, SOURCE
// authorized for the tick, a local maker's GET_ADDRESS authorized for its received
// token, the cancelled or edited swap known, owned and open, and an EXPIRATION
// still in the future.
async function validateGeneral(handler, st){
    let { format, data, isCrossChain, swapInfo } = st;
    let error = st.error;

    if(!error && await handler.actions.protocolChanges.isEnabled('EXACT_INTEGER_WIRE_FIELDS', data['BLOCK_INDEX'])){
        for(let field of ['EXPIRATION', 'ALLOW_LIST', 'BLOCK_LIST', 'SWAP_ACTION_INDEX']){
            if(!handler.util.isNull(data[field]) && !handler.util.isExactInteger(data[field])){
                error = 'invalid: ' + field + ' (format)';
                break;
            }
        }
    }

    // Verify SOURCE is not sleeping
    if(!error && await handler.indexerDb.isActionAllowed(data['SOURCE'], null, data['BLOCK_INDEX']) == false)
        error = 'invalid: SOURCE (sleeping)';

    // Verify TICK is not sleeping
    if(!error && format==0 && await handler.indexerDb.isActionAllowed(null, data['GIVE_TICK'], data['BLOCK_INDEX']) == false)
        error = 'invalid: TICK (sleeping)';

    // Verify no pipe in MEMO (pipe is field delimiter)
    if(!error && !handler.util.isNull(data['MEMO']) && String(data['MEMO']).indexOf('|')!=-1)
        error = 'invalid: MEMO (pipe)';

    // Verify no semicolon in MEMO (semicolon is action delimiter)
    if(!error && !handler.util.isNull(data['MEMO']) && String(data['MEMO']).indexOf(';')!=-1)
        error = 'invalid: MEMO (semicolon)';

    // Verify MEMO is shorter than MAX_MEMO_LENGTH
    if(!error && String(data['MEMO']).length > handler.config['MAX_MEMO_LENGTH'])
        error = 'invalid: MEMO (length)';

    // Verify TICK action is allowed from SOURCE (allow/block lists)
    if(!error && format==0 && await handler.indexerDb.isActionAllowed(
        data['SOURCE'], data['GIVE_TICK'], data['BLOCK_INDEX'],
        data['CONTRACT_POLICY_POINT_MEMBERSHIP'] === true) == false)
        error = 'invalid: SOURCE (not authorized)';

    // Below ORDER_SWAP_PAYOUT_POLICY_PER_TOKEN check each legacy policy; at or above
    // it check only the policy for the token the maker receives.
    let checkMakerPolicy = !error && format==0 && !isCrossChain &&
        gateRegistry.activeAt(MAKER_POLICY_ADMISSION_KEY, handler.config['NETWORK'], handler.config['COIN'], data['BLOCK_INDEX'], null);
    let perTokenPayoutPolicy = checkMakerPolicy &&
        gateRegistry.activeAt(PAYOUT_POLICY_KEY, handler.config['NETWORK'], handler.config['COIN'], data['BLOCK_INDEX'], null);
    if(checkMakerPolicy && !perTokenPayoutPolicy && await handler.indexerDb.isActionAllowed(
        data['GET_ADDRESS'], data['GIVE_TICK'], data['BLOCK_INDEX'],
        data['CONTRACT_POLICY_POINT_MEMBERSHIP'] === true) == false)
        error = 'invalid: GET_ADDRESS (not authorized for GIVE_TICK)';
    if(!error && checkMakerPolicy && await handler.indexerDb.isActionAllowed(
        data['GET_ADDRESS'], data['GET_TICK'], data['BLOCK_INDEX'],
        data['CONTRACT_POLICY_POINT_MEMBERSHIP'] === true) == false)
        error = 'invalid: GET_ADDRESS (not authorized for GET_TICK)';

    // Refuse a SWAP_ACTION_INDEX that stores as NULL: the swap_cancels and swap_edits rows
    // hold it in a NOT NULL column (recordSwap stores the refusal with a placeholder)
    if(!error && (format==1 || format==2) &&
       handler.util.storesAsNull(data['SWAP_ACTION_INDEX'], handler.config['INTEGER_FIELDS']['SWAP_ACTION_INDEX']))
        error = 'invalid: SWAP_ACTION_INDEX (format)';

    // Validate SWAP_ACTION_INDEX is valid SWAP
    if(!error && (format==1 || format==2) && !swapInfo)
        error = 'invalid: SWAP_ACTION_INDEX (unknown)';

    // Verify SOURCE address is owner of the SWAP_ACTION_INDEX swap
    if(!error && (format==1 || format==2) && data['SOURCE']!=swapInfo['SOURCE'])
        error = 'invalid: SOURCE (not owner)';

    // Validate SWAP_ACTION_INDEX is valid SWAP with a status of open
    if(!error && (format==1 || format==2) && swapInfo['SWAP_STATUS']!='open')
        error = 'invalid: SWAP_ACTION_INDEX (swap not open)';

    if(!error && format==2 && marketExpiration.active(handler.config, data) &&
       await marketExpiration.isExpired(handler.indexerDb, 'swap', data['SWAP_ACTION_INDEX'], data['BLOCK_TIME']))
        error = 'invalid: SWAP_ACTION_INDEX (swap expired)';

    // A cross-chain GET token needs a pinned remote token row once the gate is active
    if(!error)
        error = (await remoteTokenAcceptError(handler, st)) || error;

    // Validate that EXPIRATION is greater than current BLOCK_TIME
    if(!error && !handler.util.isNull(data['EXPIRATION']) && handler.util.bclte(data['EXPIRATION'], data['BLOCK_TIME']))
        error = "invalid: EXPIRATION (past)";

    st.error = error;
}

// The ALLOW_LIST / BLOCK_LIST fields: a numeric list id must name a known LIST of a type
// this action accepts.
async function validateLists(handler, st){
    let { format, data } = st;
    let error = st.error;

    // At/after the list_edit_remove_activation row an edit (Version 2) may carry `0` to
    // remove the list; below it `0` falls through to the lookup and is an unknown list.
    let removeActive = (format==2) && gateRegistry.activeAt('list_edit_remove_activation.LIST_EDIT_REMOVE_ACTIVATION', handler.config['NETWORK'], handler.config['COIN'], null, data['BLOCK_TIME']);

    // Validate LIST fields (ALLOW_LIST / BLOCK_LIST)
    if(!error){
        for(let name of handler.config['LIST_FIELDS']){
            // A `0` that removes the list names no LIST, so there is nothing to look up
            if(removeActive && String(data[name])==='0')
                continue;
            // Only look up and validate this list field when it holds a numeric list id
            if(!error && !handler.util.isNull(data[name]) && handler.util.isNumeric(data[name])){
                // Get LIST type and information
                let type = await handler.indexerDb.getListType(data[name], data['BLOCK_INDEX']);

                // Verify LIST exist
                if(!error && type===false)
                    error = 'invalid: ' + name + ' (unknown)';

                // Verify LIST type is supported
                if(!error && !handler.listTypes.includes(type))
                    error = 'invalid: ' + name + ' (unsupported)';
            }
        }
    }

    st.error = error;
}

// Reserve GIVE_AMOUNT out of SOURCE's balances, so the fee check that follows sees what
// is left once the swap's escrow is taken.
function reserveGiveAmount(handler, st){
    let { format, data, isOwnershipGive, giveTokenInfo } = st;
    let error    = st.error;
    let balances = st.balances;

    // Refuse only wire amounts that the raw ledger arithmetic cannot parse. All earlier
    // swap verdicts have already run, and the debit below is the first throwing use.
    if(!error && format==0 && !isOwnershipGive && !handler.util.bcparses(data['GIVE_AMOUNT']))
        error = 'invalid: GIVE_AMOUNT (format)';

    // Verify SOURCE has enough balances to cover GIVE_AMOUNT (skip for ownership; no balance to escrow)
    if(!error && format==0 && !isOwnershipGive && !handler.util.hasBalance(balances, giveTokenInfo['TICK_ID'], data['GIVE_AMOUNT']))
        error = 'invalid: insufficient funds (GIVE_AMOUNT)';

    // Adjust balances to reduce by SWAP GIVE_AMOUNT (skip for ownership)
    if(!error && format==0 && !isOwnershipGive)
        balances = handler.util.debitBalances(balances, giveTokenInfo['TICK_ID'], data['GIVE_AMOUNT']);

    st.error    = error;
    st.balances = balances;
}

module.exports = { validateTickAndCoin, validateFormats, validateOwnership, validateGeneral, validateLists, reserveGiveAmount };
