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
 * Own-key TICK memo tables. SEND keeps its per-tick sleeping, SOURCE
 * authorization and gated-pack answers, and BATCH its per-tick issuance
 * price, in tables keyed by the wire TICK. From the activation those tables
 * are null-prototype objects, so a TICK spelled like an Object.prototype
 * member (constructor, __proto__, hasOwnProperty) reads as not yet looked up
 * instead of returning the inherited member. Below it they are plain objects
 * as before, so replayed verdicts stay the same.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../consensus/gate_registry');

// Rides the anchor row root row: the same per-chain heights, set by the same
// kit write, and armed on regtest by the same XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION.
// Read through the registry on every call, so the regtest arm applies as it stands.
const TICK_OWN_KEY_ACTIVATION = 'anchor_row_root_activation.ANCHOR_ROW_ROOT_ACTIVATION';

// True at and above the activation on the processing chain's own height.
function tickOwnKeyActive(config, blockIndex){
    return !!config && typeof config['NETWORK'] === 'string' && typeof config['COIN'] === 'string' &&
        gateRegistry.activeAt(TICK_OWN_KEY_ACTIVATION, config['NETWORK'], config['COIN'],
            Number(blockIndex), null);
}

// An empty TICK-keyed memo table for an action at blockIndex.
function tickMemo(config, blockIndex){
    return tickOwnKeyActive(config, blockIndex) ? Object.create(null) : {};
}

module.exports = { TICK_OWN_KEY_ACTIVATION, tickOwnKeyActive, tickMemo };
