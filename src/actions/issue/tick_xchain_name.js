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
 * XChain Platform Action - ISSUE reservation of names containing XCHAIN.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../consensus/gate_registry');

const XCHAIN_NAME_KEY = 'xchain_name_reserved_activation.XCHAIN_NAME_RESERVED_ACTIVATION';
const RESERVED_WORD = 'XCHAIN';
const XCHAIN_NAME_REFUSAL = 'invalid: TICK (reserved)';

// Test the part of a name its issuer chooses: a whole top-level name, or what follows the last
// dot of a sub-token. A caret form is an id reference and names no new token.
function claimsXchainName(tick){
    let text = String(tick);
    if(text.startsWith('^')) return false;
    return text.slice(text.lastIndexOf('.') + 1).toUpperCase().includes(RESERVED_WORD);
}

// Refuse a new name containing XCHAIN from the activation height on. Creation only: a token that
// exists keeps its name, its edits and its sub-tokens. Runs on ctx like the other ISSUE rules.
async function validateXchainName(ctx){
    let { data, isGasTick } = ctx;

    if(ctx.error || !gateRegistry.activeAt(XCHAIN_NAME_KEY, this.config['NETWORK'], this.config['COIN'], data['BLOCK_INDEX'], null))
        return;

    // Leave system-issued rows (genesis, bridge copies) and the gas tick to their own rules
    if(data['IS_GENESIS'] || isGasTick || !claimsXchainName(data['TICK']))
        return;

    // Probe without interning, so a refused name takes no ticker id from this read
    let existing = await this.resolveOnlyGetTokenInfo(data['TICK'], data['BLOCK_INDEX'], data['ACTION_INDEX']);
    if(!existing)
        ctx.error = XCHAIN_NAME_REFUSAL;
}

module.exports = { XCHAIN_NAME_KEY, claimsXchainName, validateXchainName };
