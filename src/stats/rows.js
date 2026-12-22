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
 *********************************************************************/

'use strict';

const CHUNK_SIZE = 1000;

const FULL_TABLE_DELETES = Object.freeze({
    stats_counts:    'DELETE FROM stats_counts',
    stats_members:   'DELETE FROM stats_members',
    stats_token:     'DELETE FROM stats_token',
    stats_address:   'DELETE FROM stats_address',
    stats_dispenser: 'DELETE FROM stats_dispenser',
    stats_market:    'DELETE FROM stats_market',
});

// The one scope several families write, with the single family that writes each bucket. A family
// reset deletes only its own buckets here, and store.js refuses a bucket missing from this list,
// so a new counter cannot be left behind by a reset.
const SHARED_BUCKET_OWNERS = Object.freeze({
    total: Object.freeze({
        addresses_registered: 'address', addresses_used: 'address',
        contracts: 'contract', contracts_valid: 'contract', contract_code_hashes: 'contract',
        contract_deployers: 'contract', contract_stakes: 'contract',
        dispenses: 'dispense_week', dispenses_valid: 'dispense_week', dispense_buyers: 'dispense_week',
        dispensers: 'dispenser', dispensers_valid: 'dispenser',
        executions: 'execution', exec_gas: 'execution', exec_constructor: 'execution', exec_callers: 'execution',
        markets: 'market', markets_priced: 'market', markets_active: 'market', markets_native_volume_24h: 'market',
        orders: 'order', order_matches: 'order',
        rewards: 'reward',
        attest_validators: 'staking', stake_active_signing_keys: 'staking', stake_signing_keys: 'staking', stakers: 'staking',
        swaps: 'swap', swap_matches: 'swap',
        tokens: 'token'
    })
});

function marks(n){
    return new Array(n).fill('?').join(',');
}

async function deleteChunks(db, prefix, values, leading){
    if(!Array.isArray(values) || values.length === 0) return;
    for(let offset = 0; offset < values.length; offset += CHUNK_SIZE){
        const chunk = values.slice(offset, offset + CHUNK_SIZE);
        await db.doQueryStrict(prefix + marks(chunk.length) + ')', (leading || []).concat(chunk));
    }
}

async function deleteStatsTokens(db, tickIds){
    return deleteChunks(db, 'DELETE FROM stats_token WHERE tick_id IN (', tickIds);
}

async function deleteStatsAddresses(db, sourceIds){
    return deleteChunks(db, 'DELETE FROM stats_address WHERE source_id IN (', sourceIds);
}

async function deleteStatsDispensers(db, actionIndexes){
    return deleteChunks(db, 'DELETE FROM stats_dispenser WHERE dispenser_action_index IN (', actionIndexes);
}

async function deleteStatsMarkets(db, marketIds){
    return deleteChunks(db, 'DELETE FROM stats_market WHERE market_id IN (', marketIds);
}

async function deleteStatsMembers(db, scope, ids){
    return deleteChunks(db, 'DELETE FROM stats_members WHERE scope=? AND entity_id IN (', ids, [scope]);
}

async function deleteStatsCounts(db, scope, buckets){
    return deleteChunks(db, 'DELETE FROM stats_counts WHERE scope=? AND bucket IN (', buckets, [scope]);
}

async function clearSharedBuckets(db, families){
    for(const scope of Object.keys(SHARED_BUCKET_OWNERS)){
        const owners = SHARED_BUCKET_OWNERS[scope];
        await deleteStatsCounts(db, scope, Object.keys(owners).filter(bucket => families.includes(owners[bucket])).sort());
    }
}

async function clearStatsScopes(db, scopes, tables){
    const scopeList = Array.isArray(scopes) ? scopes : [];
    if(scopeList.length > 0){
        await deleteChunks(db, 'DELETE FROM stats_counts WHERE scope IN (', scopeList);
        await deleteChunks(db, 'DELETE FROM stats_members WHERE scope IN (', scopeList);
    }
    for(const table of (Array.isArray(tables) ? tables : [])){
        const statement = FULL_TABLE_DELETES[table];
        if(!statement) throw new Error('Unknown stats table: ' + table);
        await db.doQueryStrict(statement);
    }
}

module.exports = {
    SHARED_BUCKET_OWNERS,
    deleteStatsTokens,
    deleteStatsAddresses,
    deleteStatsDispensers,
    deleteStatsMarkets,
    deleteStatsMembers,
    deleteStatsCounts,
    clearStatsScopes,
    clearSharedBuckets,
};
