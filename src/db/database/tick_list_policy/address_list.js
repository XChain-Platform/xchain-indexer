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
 * XChain Indexer - Address list membership by stored address identity
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../../consensus/gate_registry');

const ADDRESS_IDENTITY_POLICY_KEY = 'address_identity_policy_activation.ADDRESS_IDENTITY_POLICY_ACTIVATION';

async function cachedAddressId(db, address, cache){
    const key = String(address);
    if(!cache.has(key)){
        const id = await db.getAddressId(address);
        cache.set(key, id === null || id === undefined ? null : Number(id));
    }
    return cache.get(key);
}

// Wrap the stored spellings getList returned for an address LIST. An exact stored spelling always
// matches. Once ADDRESS_IDENTITY_POLICY_ACTIVATION is armed, a miss falls back to the collated
// index_addresses row id, the identity every credit lands on, compared with the list's item ids;
// the id reads run only on that miss. Below activation membership is the legacy exact-string test.
function addressListMatcher(db, listIndex, blockIndex, listed, config=db.config, cache=new Map()){
    const members = listed || [];
    const identity = members.length > 0 && gateRegistry.activeAt(
        ADDRESS_IDENTITY_POLICY_KEY, config['NETWORK'], config['COIN'], blockIndex, null);
    let ids = null;
    return {
        length: members.length,
        async has(address){
            if(members.includes(address))
                return true;
            if(!identity || address === null || address === undefined)
                return false;
            const id = await cachedAddressId(db, address, cache);
            if(id === null)
                return false;
            if(ids === null)
                ids = new Set((await db.getListItemIds(listIndex, blockIndex) || []).map(Number));
            return ids.has(id);
        }
    };
}

// Read an address LIST and wrap it; a rejected reference reads as an empty list.
async function readAddressList(db, listIndex, blockIndex, config=db.config, cache=new Map()){
    return addressListMatcher(db, listIndex, blockIndex, await db.getList(listIndex, blockIndex), config, cache);
}

module.exports = { addressListMatcher, readAddressList };
