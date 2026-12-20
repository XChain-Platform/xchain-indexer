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
 * authorization and gated-pack answers, BATCH its per-tick issuance price,
 * and LIST its per-item edit and invalid status, in tables keyed by the wire
 * TICK or item. From the activation those tables
 * are null-prototype objects, so a TICK spelled like an Object.prototype
 * member (constructor, __proto__, hasOwnProperty) reads as not yet looked up
 * instead of returning the inherited member. Below it they are plain objects
 * as before, so replayed verdicts stay the same. The gated-pack table of a
 * top-level or BATCH SEND is own-keyed wherever SEND's TICK cache is; below
 * the activation it gives each inherited name the answer the plain table
 * gave, except a name whose member cannot be iterated as a pack list.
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

// Below the activation a plain gated-pack table answers a TICK spelled like an
// Object.prototype member with that member, used as the pack list. These members have no
// positive length, so they read as no packs and the handoff rule is skipped; the
// own-keyed table keeps that answer for them. Every other member (constructor,
// hasOwnProperty and the rest) is a callable with a positive length that the pack loop
// cannot iterate. A top-level or BATCH SEND that reaches the loop with one throws, and
// its block rolls back and retries without end, so there such a TICK is looked up like
// any other. An emitted SEND keeps the plain table, because the emission catch records
// that throw as the execution's verdict; so does a SEND below the TICK cache activation,
// where the TICK cache is plain as well.
const NO_PACK_MEMBERS = Object.freeze(['__proto__', 'toString', 'valueOf', 'toLocaleString']);

// True when the own-keyed table below the activation answers tick with no packs and no read.
function inheritedPackListSkipped(tick){
    return NO_PACK_MEMBERS.includes(tick);
}

module.exports = { TICK_OWN_KEY_ACTIVATION, NO_PACK_MEMBERS, tickOwnKeyActive, tickMemo, inheritedPackListSkipped };
