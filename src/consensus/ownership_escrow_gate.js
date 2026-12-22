/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('./gate_registry');

const KEY = 'ownership_escrow_holder_activation.OWNERSHIP_ESCROW_HOLDER_ACTIVATION';
const OWNERSHIP_ESCROW_HOLDER_ACTIVATION = gateRegistry.copy(KEY);

function isOwnershipEscrowHolderActive(height, network, coin){
    return gateRegistry.activeAt(KEY, network, coin, height, null);
}

function activationHeight(network, coin){
    let heights = gateRegistry.get(KEY);
    let coinKey = String(coin) + ':' + String(network);
    if(Object.prototype.hasOwnProperty.call(heights, coinKey))
        return Number(heights[coinKey]);
    return Number(heights[network]);
}

// The one block where the gate turns on: active here and not on the block before.
function isActivationBlock(height, network, coin){
    let h = Number(height);
    if(!Number.isInteger(h)) return false;
    return isOwnershipEscrowHolderActive(h, network, coin) &&
        !isOwnershipEscrowHolderActive(h - 1, network, coin);
}

// Whether this offer is the one holding its tick's ownership gate.
async function holdsGate(db, offer){
    let holder = await db.getTokenEscrow(offer['GIVE_TICK']);
    return holder !== null && holder !== undefined && Number(holder) === Number(offer['ACTION_INDEX']);
}

function active(config, data){
    return isOwnershipEscrowHolderActive(data['BLOCK_INDEX'], config['NETWORK'], config['COIN']);
}

async function clearForOffer(db, config, data, tick, offerActionIndex){
    if(active(config, data))
        return await db.clearTokenEscrow(tick, offerActionIndex);
    return await db.clearTokenEscrow(tick);
}

async function canSettleOffer(db, config, data, offer, tokenInfo){
    if(!active(config, data) || Number(offer['GIVE_OWNERSHIP'] || 0) !== 1)
        return true;
    let escrowHolder = await db.getTokenEscrow(offer['GIVE_TICK']);
    let token = tokenInfo;
    if(!token || String(token['TICK']) !== String(offer['GIVE_TICK']))
        token = await db.getTokenInfo(offer['GIVE_TICK'], data['BLOCK_INDEX'], data['ACTION_INDEX']);
    return escrowHolder !== null && escrowHolder !== undefined && token &&
        Number(escrowHolder) === Number(offer['ACTION_INDEX']) &&
        String(token['OWNER']) === String(offer['SOURCE']);
}

module.exports = {
    OWNERSHIP_ESCROW_HOLDER_ACTIVATION,
    active, activationHeight, canSettleOffer, clearForOffer, holdsGate,
    isActivationBlock, isOwnershipEscrowHolderActive
};
