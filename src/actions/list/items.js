// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

const gateRegistry = require('../../consensus/gate_registry');
const tickCoin = require('./tick_coin.js');
const bulkIds = require('../../db/lists/bulk_ids.js');
const { addressRefId } = require('./address_ref_parse.js');

const REMOVE_BY_ID_KEY = 'list_remove_by_address_id_activation.LIST_REMOVE_BY_ADDRESS_ID_ACTIVATION';

function removesByStoredAddress(handler, data, format){
    return data['TYPE']==2 && data['EDIT']==2 && handler.isEditFormat(format) &&
        gateRegistry.activeAt(REMOVE_BY_ID_KEY, handler.config['NETWORK'], handler.config['COIN'],
            data['BLOCK_INDEX'], null);
}

async function storedRemovalItem(item, data, format, list){
    if(!removesByStoredAddress(this, data, format))
        return null;
    const id = await this.indexerDb.getAddressId(item);
    if(id === null) return null;
    const stored = await this.indexerDb.resolveAddressRef('^' + id);
    return list.includes(stored) ? stored : null;
}

// The address each wire item names and the member a removal of it takes out, for every item
// of an address list at once. Null leaves the item by item reads to answer.
async function prefetchAddressItems(handler, texts, data, format, list){
    let db = handler.indexerDb;
    if(data['TYPE']!=2 || texts.length < 2 || !bulkIds.canReadInBulk(db) ||
       !texts.every((text) => typeof text === 'string'))
        return null;
    let refs = handler.addressRefActive(data) ? texts.map(addressRefId) : texts.map(() => null);
    let named = await bulkIds.addressesById(db, refs.filter((id) => id !== null));
    let items = texts.map((text, n) => refs[n] === null ? text : named.get(refs[n]) ?? text);
    if(!removesByStoredAddress(handler, data, format))
        return items.map((item) => ({ item, stored: null }));
    let ids     = await bulkIds.addressIds(db, items);
    let known   = [...ids.values()].filter((id) => id !== null).map(String);
    let spelled = await bulkIds.addressesById(db, known);
    let members = new Set(list);
    return items.map((item) => {
        let stored = spelled.get(String(ids.get(item)));
        return { item, stored: members.has(stored) ? stored : null };
    });
}

module.exports = {
    async loadListMembers(data){
        if(data['TYPE']==3)
            return this.loadUnionMembers(data);
        return this.indexerDb.getList(data['LIST_ACTION_INDEX'], data['BLOCK_INDEX']);
    },

    async collectEditItems(data, format, params, edit, list){
        let firstItemIndex = this.itemStartIndex[format];
        let prefetched = await prefetchAddressItems(this, params.slice(firstItemIndex), data, format, list);
        for(let idx in params){
            if(Number(idx) < firstItemIndex) continue;
            let status = 'valid';
            let ready = prefetched && prefetched[Number(idx) - firstItemIndex];
            let item = ready ? ready.item : await this.resolveAddressItem(params[idx], data);
            const stored = ready ? ready.stored : await storedRemovalItem.call(this, item, data, format, list);
            if(stored !== null) item = stored;
            if(data['TYPE']==3)
                ({ item, status } = await this.checkUnionItem(item, data));
            if(data['TYPE']==1)
                ({ item, status } = await tickCoin.checkTickItem.call(this, item, data));
            if(data['TYPE']==2 && stored === null && !this.indexerDb.isAnyCoinAddress(item, data['BLOCK_INDEX']))
                status = 'invalid: ADDRESS (format)';
            edit[item] = status;
        }
    },

    applyEditItems(data, format, edit, list, invalid){
        let changes = 0;
        let members = new Set(list);
        let removed = new Set();
        for(let item in edit){
            let status = edit[item];
            if(status!='valid'){
                invalid[item] = status;
                continue;
            }
            if((this.isCreateFormat(format) ||
                (this.isEditFormat(format) && data['EDIT']==1)) && !members.has(item)){
                members.add(item);
                list.push(item);
                changes++;
            }
            if(this.isEditFormat(format) && data['EDIT']==2 && members.has(item)){
                removed.add(item);
                changes++;
            }
        }
        // Take each removed item's first place out in one pass; the rest keep their order.
        if(removed.size > 0){
            let kept = list.filter((item) => !removed.delete(item));
            list.length = 0;
            for(let item of kept) list.push(item);
        }
        return changes;
    },
};
