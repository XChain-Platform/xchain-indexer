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
 * XChain Indexer - Token list policy reads and membership checks
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../../consensus/gate_registry');

const TOKEN_GATE_LIST_AT_BLOCK_KEY = 'token_gate_list_at_block.TOKEN_GATE_LIST_AT_BLOCK';
const ADDRESS_IDENTITY_POLICY_KEY = 'address_identity_policy_activation.ADDRESS_IDENTITY_POLICY_ACTIVATION';

// Gate this SOURCE policy's block-bound read with TOKEN_GATE_LIST_AT_BLOCK.
// Keep AIRDROP recipient policy and membership bound to its action block; its source file
// owns that read, and changing the replay scope requires a separate activation.
async function readTickListPolicy(db, tick, block_index, config=db.config, util=db.util, options={}){
    const policyAtBlock = gateRegistry.activeAt(
        TOKEN_GATE_LIST_AT_BLOCK_KEY,
        config['NETWORK'],
        config['COIN'],
        block_index,
        null
    );
    const lookupBlockIndex = policyAtBlock ? block_index : undefined;
    const addressIdentity = gateRegistry.activeAt(
        ADDRESS_IDENTITY_POLICY_KEY,
        config['NETWORK'],
        config['COIN'],
        block_index,
        null
    );
    // List policy consumes only ALLOW_LIST/BLOCK_LIST. Supply is neither a policy input nor
    // returned to the caller, so do not aggregate the token's ledger history here.
    const info = await db.getTokenInfo(tick, lookupBlockIndex, undefined, { supply: false });
    const hasAllowList = info && !util.isNull(info['ALLOW_LIST']) && util.isNumeric(info['ALLOW_LIST']);
    const hasBlockList = info && !util.isNull(info['BLOCK_LIST']) && util.isNumeric(info['BLOCK_LIST']);
    if(options.pointMembership === true){
        return {
            allow: hasAllowList ? info['ALLOW_LIST'] : null,
            block: hasBlockList ? info['BLOCK_LIST'] : null,
            addressIdentity, db, memberIds: new Map(), memberships: new Map(),
            pointMembership: true, blockIndex: lookupBlockIndex,
        };
    }
    const [allowList, blockList] = await Promise.all([
        hasAllowList
            ? (addressIdentity ? db.getListItemIds(info['ALLOW_LIST'], lookupBlockIndex)
                : db.getList(info['ALLOW_LIST'], lookupBlockIndex))
            : Promise.resolve(null),
        hasBlockList
            ? (addressIdentity ? db.getListItemIds(info['BLOCK_LIST'], lookupBlockIndex)
                : db.getList(info['BLOCK_LIST'], lookupBlockIndex))
            : Promise.resolve(null)
    ]);
    return {
        allow: allowList ? new Set(allowList) : null,
        block: blockList ? new Set(blockList) : null,
        addressIdentity, db, memberIds: new Map(),
    };
}

// Resolve the checked address through the collated index_addresses lookup, the identity
// every credit lands on, and remember it for this policy's later legs.
async function policyMemberId(address, policy){
    const key = String(address);
    if(!policy.memberIds.has(key)){
        const id = await policy.db.getAddressId(address);
        policy.memberIds.set(key, id === null || id === undefined ? null : Number(id));
    }
    return policy.memberIds.get(key);
}

async function isAddressAllowedByTickPolicy(address, policy){
    if(!policy.allow && !policy.block)
        return true;
    const member = policy.addressIdentity ? await policyMemberId(address, policy) : address;
    if(policy.pointMembership){
        async function has(listIndex){
            if(member === null) return false;
            const key = String(listIndex) + ':' + String(member);
            if(!policy.memberships.has(key))
                policy.memberships.set(key, await policy.db.hasListItemId(
                    listIndex, policy.blockIndex, member));
            return policy.memberships.get(key);
        }
        if(policy.allow && !await has(policy.allow)) return false;
        if(policy.block && await has(policy.block)) return false;
        return true;
    }
    if(policy.allow && !policy.allow.has(member))
        return false;
    if(policy.block && policy.block.has(member))
        return false;
    return true;
}

module.exports = { readTickListPolicy, isAddressAllowedByTickPolicy };
