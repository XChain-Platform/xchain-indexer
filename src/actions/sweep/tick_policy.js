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
 **********************************************************************
 *
 * Per-tick sleep and address-list policy for SWEEP balance routes.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../consensus/gate_registry');

const SWEEP_LIST_SLEEP_KEY = 'sweep_list_sleep_activation.SWEEP_LIST_SLEEP_ACTIVATION';

function policyActive(config, data){
    return gateRegistry.activeAt(SWEEP_LIST_SLEEP_KEY, config['NETWORK'],
        data['COIN'] || config['COIN'], data['BLOCK_INDEX'], null);
}

async function isSweepTickAllowed(indexerDb, config, data, tick, source, destination, cache){
    if(!policyActive(config, data)) return true;

    let key = JSON.stringify([data['BLOCK_INDEX'], tick, source, destination]);
    if(cache && cache.has(key)) return cache.get(key);

    let allowed = await indexerDb.isActionAllowed(null, tick, data['BLOCK_INDEX']);
    if(allowed)
        allowed = await indexerDb.isActionAllowed(source, tick, data['BLOCK_INDEX']);
    if(allowed)
        allowed = await indexerDb.isActionAllowed(destination, tick, data['BLOCK_INDEX']);

    allowed = allowed !== false;
    if(cache) cache.set(key, allowed);
    return allowed;
}

async function blockedSweepBalanceTickIds(handler, data, state, error){
    let blocked = new Set();
    if(error || data['BALANCES'] != 1 || !policyActive(handler.config, data)) return blocked;

    for(let tickId of Object.keys(state.balances)){
        let tick = await state.resolveTicker(Number(tickId));
        if(handler.util.isNull(tick)) continue;
        let allowed = await isSweepTickAllowed(handler.indexerDb, handler.config, data,
            tick, data['SOURCE'], data['DESTINATION'], state.tickPolicyCache);
        if(!allowed) blocked.add(Number(tickId));
    }
    return blocked;
}

module.exports = { SWEEP_LIST_SLEEP_KEY, isSweepTickAllowed, blockedSweepBalanceTickIds };
