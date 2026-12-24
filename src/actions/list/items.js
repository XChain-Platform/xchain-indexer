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

const REMOVE_BY_ID_KEY = 'list_remove_by_address_id_activation.LIST_REMOVE_BY_ADDRESS_ID_ACTIVATION';

async function storedRemovalItem(item, data, format, list){
    if(data['TYPE']!=2 || data['EDIT']!=2 || !this.isEditFormat(format) ||
       !gateRegistry.activeAt(REMOVE_BY_ID_KEY, this.config['NETWORK'], this.config['COIN'],
           data['BLOCK_INDEX'], null))
        return null;
    const id = await this.indexerDb.getAddressId(item);
    if(id === null) return null;
    const stored = await this.indexerDb.resolveAddressRef('^' + id);
    return list.includes(stored) ? stored : null;
}

module.exports = {
    async loadListMembers(data){
        if(data['TYPE']==3)
            return this.loadUnionMembers(data);
        return this.indexerDb.getList(data['LIST_ACTION_INDEX'], data['BLOCK_INDEX']);
    },

    async collectEditItems(data, format, params, edit, list){
        let firstItemIndex = this.itemStartIndex[format];
        for(let idx in params){
            if(Number(idx) < firstItemIndex) continue;
            let status = 'valid';
            let item = await this.resolveAddressItem(params[idx], data);
            const stored = await storedRemovalItem.call(this, item, data, format, list);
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
        for(let item in edit){
            let status = edit[item];
            if(status!='valid'){
                invalid[item] = status;
                continue;
            }
            if((this.isCreateFormat(format) ||
                (this.isEditFormat(format) && data['EDIT']==1)) && !list.includes(item)){
                list.push(item);
                changes++;
            }
            if(this.isEditFormat(format) && data['EDIT']==2 && list.includes(item)){
                list.splice(list.indexOf(item), 1);
                changes++;
            }
        }
        return changes;
    },
};
