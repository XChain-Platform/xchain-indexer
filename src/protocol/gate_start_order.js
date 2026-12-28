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
 * Gates that may not start in any order
 *
 * Where the VM allocation meter is active, a deploy without a constructor owes
 * the price of its source on top of its fee. The deploy fee cap keeps what a
 * deploy is charged within the GAS its source holds, so on every chain it
 * starts at the meter's height or earlier.
 *
 ********************************************************************/

'use strict';

const { UNARMED } = require('../protocol_changes/core.js');

const METER = 'vm_allocation_meter_activation.VM_ALLOCATION_METER_ACTIVATION';
const FEE_CAP = 'deploy_fee_cap_activation.DEPLOY_FEE_CAP_ACTIVATION';

// The height a row starts at on a chain ('BTC:mainnet' or 'mainnet'), a coin's own entry
// before its network's as activeAt() reads it, and Infinity where it never starts.
function startOf(table, chain) {
    const entry = Object.hasOwn(table, chain) ? table[chain] : table[chain.slice(chain.indexOf(':') + 1)];
    return typeof entry === 'number' && entry < UNARMED ? entry : Infinity;
}

/**
 * Throws unless the deploy fee cap starts no later than the allocation meter on every chain.
 * @param {{get: Function}} registry
 */
function assertStartOrder(registry) {
    const meter = registry.get(METER), cap = registry.get(FEE_CAP);
    for (const chain of new Set([...Object.keys(meter), ...Object.keys(cap)])) {
        const [capStart, meterStart] = [startOf(cap, chain), startOf(meter, chain)];
        if (capStart > meterStart) throw new Error('protocol changes: the deploy fee cap must start no later than the VM ' +
            'allocation meter, but ' + chain + ' has heights ' + capStart + ' and ' + meterStart);
    }
}

module.exports = { assertStartOrder };
