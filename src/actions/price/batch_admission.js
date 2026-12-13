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
 * XChain Platform Action - PRICE: batch hub push admission
 *
 * One predicate for the batch push and for its reorg retraction, so a chain never
 * retracts a window it did not push.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../consensus/gate_registry');

const BATCH_ADMISSION_KEY = 'price_batch_admission_activation.PRICE_BATCH_ADMISSION_ACTIVATION';
const ADMITTED_SET_KEY = 'price_fee_batch_landed_activation.PRICE_LANDING_CHAINS';

// Whether a PRICE batch in block `blockIndex` on `coin` is pushed to the hub. From the
// price_batch_admission_activation height on, only a coin in the network's
// price_fee_batch_landed_activation set pushes; below it every coin does, as before.
function handsBatchToHub(network, coin, blockIndex){
    if(gateRegistry.activeAt(BATCH_ADMISSION_KEY, network, coin, blockIndex, null) !== true)
        return true;
    const sets = gateRegistry.get(ADMITTED_SET_KEY) || {};
    const set = Object.prototype.hasOwnProperty.call(sets, network) ? sets[network] : [];
    return set.includes(String(coin || '').trim().toUpperCase());
}

module.exports = { handsBatchToHub, BATCH_ADMISSION_KEY };
