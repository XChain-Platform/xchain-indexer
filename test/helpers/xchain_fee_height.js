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
 * Moves the all-chains XCHAIN fee height for one test, over whatever read overlay
 * the registry already has, and puts that overlay back afterwards.
 *
 ********************************************************************/

'use strict';

// The instance the fee lane reads: a test that reloads protocol_changes.js leaves a second one behind
const { registry } = require('../../src/consensus/gate_registry.js');
const { GATE } = require('../../src/consensus/xchain_fee_lane.js');

const NEVER = Number.MAX_SAFE_INTEGER;

// One height for every chain and network; returns the function that restores the overlay.
function setXchainFeeHeight(height){
    const before = registry.getReadOverlay();
    const table = Object.freeze({ mainnet: height, testnet: height, regtest: height });
    registry.setReadOverlay((key, value) =>
        key === GATE ? table : (before ? before(key, value) : value));
    return () => registry.setReadOverlay(before || ((key, value) => value));
}

async function withXchainFeeHeight(height, fn){
    const restore = setXchainFeeHeight(height);
    try { return await fn(); } finally { restore(); }
}

// Mocha hooks: every test of the calling describe block runs below the height.
function belowXchainFeeHeight(){
    let restore;
    beforeEach(() => { restore = setXchainFeeHeight(NEVER); });
    afterEach(() => restore());
}

module.exports = { NEVER, setXchainFeeHeight, withXchainFeeHeight, belowXchainFeeHeight };
