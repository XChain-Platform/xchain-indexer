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
    deleteStatsTokens,
    deleteStatsAddresses,
    deleteStatsDispensers,
    deleteStatsMarkets,
    deleteStatsMembers,
    deleteStatsCounts,
    clearStatsScopes,
};
