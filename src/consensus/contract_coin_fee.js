// Copyright (c) 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

// Require the existing contract fee without a GAS token from each chain's height.
const gateRegistry = require('./gate_registry.js');

// How long before the start height a silent caller is already answered by the new rule.
const FEE_NOTICE_SECONDS = 3600;
// Target block spacing per chain. A chain not listed gets the shortest, so its notice is never late.
const BLOCK_SECONDS = { BTC: 600, LTC: 150, DOGE: 60 };

const GATE = 'contract_coin_fee_activation.CONTRACT_COIN_FEE_ACTIVATION';

function active(config, data){
    return !!data && gateRegistry.activeAt(GATE, config['NETWORK'], config['COIN'], data['BLOCK_INDEX'], null);
}

function chargeable(config, data, tokenInfo){
    // Only synthetic dry runs use the notice window; decoded booking stays at its height.
    return !!tokenInfo || (data && data['DRY_RUN'] === true
        ? quoteDue(config, data['BLOCK_INDEX']) : active(config, data));
}

function startHeight(config){
    let table = gateRegistry.registry.get(GATE);
    let own = config['COIN'] + ':' + config['NETWORK'];
    let height = Object.prototype.hasOwnProperty.call(table, own) ? table[own] : table[config['NETWORK']];
    return typeof height === 'number' && height < gateRegistry.UNARMED ? height : null;
}

// One hour of target blocks gives a signed transaction time to reach activation.
function noticeHeight(config, start = startHeight(config)){
    if(start === null) return null;
    let spacing = BLOCK_SECONDS[config['COIN']] || Math.min(...Object.values(BLOCK_SECONDS));
    return Math.max(0, start - Math.ceil(FEE_NOTICE_SECONDS / spacing));
}

function quoteDue(config, blockIndex){
    let notice = noticeHeight(config);
    return notice !== null && Number.isFinite(Number(blockIndex)) && Number(blockIndex) >= notice;
}

// Explain why a notice-window quote needs the price for its start block.
function missingPriceError(config, blockIndex, error, share = 'protocol fee'){
    if(!quoteDue(config, blockIndex) || Number(blockIndex) >= startHeight(config) ||
       typeof error !== 'string' || !error.includes('no current oracle price')) return error;
    return error + '; the ' + share + ' applies from block ' + startHeight(config) +
        ', but its oracle price is missing or stale';
}

// Tell clients when the coin-only amount becomes compulsory on chain.
function discloseQuote(config, blockIndex, quote, share = 'quoted protocol fee'){
    if(!quoteDue(config, blockIndex)) return quote;
    quote.contractCoinFeeStartHeight = startHeight(config);
    quote.note = (quote.note || '') + ' Without XCHAIN, pay the ' + share + ' in ' +
        config['COIN'] + ' from block ' + quote.contractCoinFeeStartHeight + '.';
    quote.error = missingPriceError(config, blockIndex, quote.error,
        share === 'quoted protocol fee' ? 'protocol fee' : share);
    return quote;
}

module.exports = { GATE, active, chargeable, startHeight, noticeHeight, quoteDue, discloseQuote, missingPriceError };
