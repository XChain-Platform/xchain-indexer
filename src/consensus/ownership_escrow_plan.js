/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 ********************************************************************/

'use strict';

const gate = require('./ownership_escrow_gate.js');
const rederiveSql = require('../db/rollback/rederive.js');

const LIVE_ORDER_STATUSES = ['open', 'cancelling', 'expiring'];
const EXPIRE_ACTIONS = { order: 'ORDER_EXPIRE', swap: 'SWAP_EXPIRE', dispenser: 'DISPENSER_EXPIRE' };

function groupOffers(offers){
    let groups = new Map();
    for(let offer of offers || []){
        let tick = String(offer.tick);
        if(!groups.has(tick)) groups.set(tick, []);
        groups.get(tick).push({
            tick, offer_type: String(offer.offer_type),
            action_index: Number(offer.action_index)
        });
    }
    for(let rows of groups.values())
        rows.sort((a, b) => a.action_index - b.action_index || a.offer_type.localeCompare(b.offer_type));
    return groups;
}

// Holder precedence among the owner's offers on one tick. The lowest action-index offer
// carrying any payment commitment comes first. With no commitment, the lowest live offer
// holds. An offer whose seller no longer owns the token never holds.
function pickHolder(rows, commitmentsByOffer, eligible){
    let types = (row) => (commitmentsByOffer.get(row.action_index) || [])
        .map(item => String(item.commitment_type));
    let owned = rows.filter(eligible);
    let committed = owned.filter(row => types(row).length > 0);
    return (committed.length > 0 ? committed : owned)[0] || null;
}

function buildOwnershipEscrowPlan(offers, commitments, eligible = () => true){
    let groups = groupOffers(offers);
    let commitmentsByOffer = new Map();
    for(let item of commitments || []){
        let offerIndex = Number(item.offer_action_index);
        if(!commitmentsByOffer.has(offerIndex)) commitmentsByOffer.set(offerIndex, []);
        commitmentsByOffer.get(offerIndex).push(item);
    }

    let ticks = [];
    for(let [tick, rows] of groups){
        let holder = pickHolder(rows, commitmentsByOffer, eligible);
        let commitmentKeys = new Set();
        for(let row of rows){
            for(let item of commitmentsByOffer.get(row.action_index) || [])
                commitmentKeys.add(String(item.commitment_type) + ':' + String(item.commitment_index));
        }
        ticks.push({
            tick,
            holder,
            losers: rows.filter(row => !holder || row.action_index !== holder.action_index),
            live_offer_count: rows.length,
            pending_commitment_count: commitmentKeys.size,
            non_owner_offer_count: rows.filter(row => !eligible(row)).length
        });
    }
    return ticks;
}

function auditOwnershipEscrow(offers, commitments, eligible = () => true){
    let plan = buildOwnershipEscrowPlan(offers, commitments, eligible);
    return {
        live_ownership_ticks: plan.length,
        ticks_with_several_live_offers: plan.filter(row => row.live_offer_count > 1).length,
        ticks_with_multiple_pending_commitments: plan.filter(row => row.pending_commitment_count > 1).length,
        non_owner_live_offers: plan.reduce((sum, row) => sum + row.non_owner_offer_count, 0),
        ambiguous_pending_commitments: (commitments || [])
            .filter(item => item.ambiguous_role === true).length
    };
}

async function readOwnershipEscrowAudit(db, blockIndex, blockTime, config = db.config){
    let offers = await db.getLiveOwnershipOffers();
    let coinpay = await db.getPendingOwnershipCoinpayCommitments();
    let crossChain = await db.getPendingOwnershipCrossChainCommitments(blockTime, blockIndex);
    let commitments = coinpay.concat(crossChain);
    let eligible = await readEligibility(db, config, offers, blockIndex, blockTime);
    return { offers, commitments, eligible,
        counts: auditOwnershipEscrow(offers, commitments, eligible) };
}

async function readOffer(db, config, offer, blockIndex, blockTime){
    if(offer.offer_type === 'order') return await db.getOrderInfo(null, offer.action_index);
    if(offer.offer_type === 'swap') return await db.getSwapInfo(null, offer.action_index);
    return await db.getDispenserInfo(config['COIN'], offer.action_index, blockTime, blockIndex);
}

// A predicate over plan rows: whether the offer's seller is the token's current owner.
async function readEligibility(db, config, offers, blockIndex, blockTime){
    let owners = new Map(), sources = new Map();
    for(let offer of offers){
        let tick = String(offer.tick);
        if(!owners.has(tick)){
            let token = await db.getTokenInfo(tick, blockIndex, null, { supply: false });
            owners.set(tick, token ? String(token['OWNER']) : null);
        }
        let row = await readOffer(db, config, offer, blockIndex, blockTime);
        sources.set(Number(offer.action_index), row ? String(row['SOURCE']) : null);
    }
    return (row) => {
        let source = sources.get(Number(row.action_index));
        return source !== null && source !== undefined && source === owners.get(String(row.tick));
    };
}

async function inject(actions, name, actionIndex, blockIndex, blockTime){
    let data = { ACTION: name, BLOCK_INDEX: blockIndex, BLOCK_TIME: blockTime, ACTION_INDEX: actionIndex };
    await actions.processAction(name, null, data, null);
}

// Retire a losing offer through the handlers that already retire offers. Each unpaid
// COINPAY obligation on an order expires first, so no later payment can settle against
// it; then the offer itself expires if it is still live.
async function expireLoser(actions, db, loser, blockIndex, blockTime){
    if(loser.offer_type === 'order'){
        let pending = await db.getPendingCoinpayObligationsByOrder(loser.action_index);
        for(let obligation of pending)
            await inject(actions, 'COINPAY_EXPIRE', Number(obligation), blockIndex, blockTime);
        let order = await db.getOrderInfo(null, loser.action_index);
        if(!order || !LIVE_ORDER_STATUSES.includes(String(order['ORDER_STATUS'])))
            return;
    }
    let name = EXPIRE_ACTIONS[loser.offer_type];
    if(!name) throw new Error('unknown ownership offer type: ' + loser.offer_type);
    await inject(actions, name, loser.action_index, blockIndex, blockTime);
}

// Runs before the activation block's transactions. The holder takes the gate first so no
// loser's expiry can release or route it; losers then expire in action-index order; the
// gates are finally stamped by the rollback re-derive, so forward processing and a reorg
// agree, and a gate left set with no live offer behind it is cleared.
async function reconcileOwnershipEscrowAtActivation(actions, db, config, blockIndex, blockTime){
    if(!gate.isActivationBlock(blockIndex, config['NETWORK'], config['COIN']))
        return null;

    let snapshot = await readOwnershipEscrowAudit(db, blockIndex, blockTime, config);
    if(snapshot.counts.ambiguous_pending_commitments > 0)
        throw new Error('ownership escrow activation found an ambiguous pending payment commitment');
    let plan = buildOwnershipEscrowPlan(snapshot.offers, snapshot.commitments, snapshot.eligible);
    for(let row of plan)
        if(row.holder) await db.setTokenEscrow(row.tick, row.holder.action_index);

    let losers = plan.flatMap(row => row.losers).sort((a, b) => a.action_index - b.action_index);
    for(let loser of losers)
        await expireLoser(actions, db, loser, blockIndex, blockTime);

    await rederiveSql.rederiveTokenEscrow(db);
    return snapshot.counts;
}

module.exports = {
    auditOwnershipEscrow,
    buildOwnershipEscrowPlan,
    readOwnershipEscrowAudit,
    reconcileOwnershipEscrowAtActivation
};
