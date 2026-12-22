// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
//
// The recorded full-control decision for every action file that debits or escrows a
// balance, or moves or locks a token deed. `sites` counts those statements, so a new one
// in a listed file needs a decision as much as a new file does. A `covered` entry names
// the outflow_routes.js routes that prove its guard over the real handler.

'use strict';

const covered  = (sites, routes, why) => ({ sites, kind: 'covered', routes, why });
// Hands SOURCE back what SOURCE put in escrow or custody.
const returned = (sites, why) => ({ sites, kind: 'returned', why });
// Delivers an offer whose controller was asked when the offer took its escrow.
const accepted = (sites, why) => ({ sites, kind: 'accepted', why });
// Pays for running the action itself, never for a move SOURCE asked to make.
const cost     = (sites, why) => ({ sites, kind: 'cost', why });
// The debited balance is not the action source's own.
const foreign  = (sites, why) => ({ sites, kind: 'foreign', why });

const DECISIONS = {
    'airdrop/settle.js': covered(1, ['AIRDROP'], 'the aggregate debit of the distribution'),
    'attest/fees.js': covered(2, ['ATTEST request fee'], 'the request fee a contract names and the EXECUTE caller funds'),
    'attest/settle.js': accepted(1, 'releases a request fee whose payer was asked when it was escrowed'),
    'bet/settle.js': covered(4, ['BET place'], 'the placed stake; resolve and refund release stakes already accepted'),
    'bet_expire.js': returned(1, 'an expired feed refunds its open stakes'),
    'callback/index.js': covered(2, ['CALLBACK payout'], 'the payout SOURCE funds; the recalled holder balances move by the issuer rule each holder accepted'),
    'coinpay/settle.js': accepted(4, 'settles an order match, or releases its unsold remainder to the seller'),
    'coinpay_expire.js': returned(5, 'an unpaid obligation hands the seller its escrow back'),
    'collect/settle.js': foreign(1, 'the reward pool pays SOURCE'),
    'cross_settle/settle_leg.js': accepted(2, 'settles the local leg of a cross-chain match'),
    'deploy/deploy_chunk.js': cost(1, 'gas for storing the code chunk'),
    'deploy/settle.js': cost(3, 'gas for the constructor run and the code it stores'),
    'deposit.js': { sites: 1, kind: 'custody', why: 'the custody guard already asks the source transfer controller' },
    'destroy/settle.js': covered(1, ['DESTROY'], 'each burned leg'),
    'dispense/settle.js': accepted(2, 'delivers from a dispenser whose create and refills were asked'),
    'dispenser/settle.js': covered(3, ['DISPENSER create', 'DISPENSER refill'], 'the balance or deed locked on create, and each refill'),
    'dispenser_close/close.js': accepted(2, 'closes to the owner, or to a sweep destination asked about at the sweep'),
    'dispenser_close/settle.js': accepted(1, 'closes to the owner, or to a sweep destination asked about at the sweep'),
    'dispenser_expire/settle.js': returned(2, 'an expired dispenser hands back its balance or deed'),
    'dividend/settle.js': covered(1, ['DIVIDEND'], 'the aggregate debit of the distribution'),
    'execute/settle.js': cost(1, 'gas for the call; every action the call emits is judged in its own handler'),
    'execute/slash_emission.js': foreign(1, 'a slashed operator is penalised by the contract its stake accepted'),
    'issue/settle.js': covered(2, ['ISSUE mint supply on an existing token', 'ISSUE ownership transfer'],
        'fresh supply and the deed-over of a token SOURCE already owns; a first issue gives up nothing held'),
    'mint/settle.js': covered(1, ['MINT to self', 'MINT to another address'], 'supply SOURCE creates'),
    'order/settle.js': covered(4, ['ORDER create'], 'the balance or deed an order locks; a cancel returns it'),
    'order_expire/settle.js': returned(1, 'an expired order hands back its escrow'),
    'order_match/settle.js': accepted(5, 'settles two offers that were each asked at creation'),
    'send/prefetch.js': foreign(1, 'reads stored debits back; it writes none'),
    'send/settle.js': { sites: 1, kind: 'existing', why: 'the SEND guard already asks the source and destination transfer controllers' },
    'slash/index.js': foreign(1, 'a proven fault penalises the operator; no key authorises it'),
    'stake/capability_stake.js': covered(2, ['STAKE v1 capability bond', 'STAKE v2 capability top-up'], 'the bond and each top-up'),
    'stake/contract_stake.js': covered(2, ['STAKE v3 contract stake'], 'the stake locked behind a contract'),
    'swap/settle.js': covered(4, ['SWAP create'], 'the balance or deed a swap locks; a cancel returns it'),
    'swap_expire/settle.js': returned(1, 'an expired swap hands back its escrow'),
    'swap_match/settle.js': accepted(4, 'settles two offers that were each asked at creation'),
    'sweep/settle.js': covered(5, ['SWEEP balances', 'SWEEP ownership', 'SWEEP order escrow', 'SWEEP swap escrow', 'SWEEP dispenser escrow'],
        'every balance, deed and open offer the sweep hands to its destination'),
    'vote/settle.js': covered(3, ['VOTE poll deposit'], 'the deposit and callback gas a poll locks; the resolution releases them'),
    'withdraw.js': { sites: 1, kind: 'custody', why: 'the owner takes its own contract custody back, under the custody guard' },
    'xbridge/lock_burn.js': covered(2, ['XBRIDGE v0 lock', 'XBRIDGE v1 burn', 'XBRIDGE v3 lock', 'XBRIDGE v4 burn'], 'the locked or burned amount')
};

const OUTFLOW_SITE = new RegExp([
    '\\b(?:debits|escrows)\\s*\\.\\s*(?:push|unshift|splice)\\s*\\(',
    '\\b(?:debits|escrows)\\s*=\\s*\\[\\s*\\[',
    '\\b(?:createDebit|createEscrow)\\s*\\(',
    '\\b(?:transferTokenOwnership|setTokenEscrow|clearTokenEscrow)\\s*\\(',
    '\\[[\'"]OWNER[\'"]\\]\\s*=(?!=)'
].join('|'), 'g');

// The statements in one source that debit, escrow, or move a deed, comments excluded.
function outflowSites(source){
    let code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    return (code.match(OUTFLOW_SITE) || []).length;
}

module.exports = { DECISIONS, outflowSites };
