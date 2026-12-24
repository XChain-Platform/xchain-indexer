/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../../consensus/gate_registry');

const ACTIVATION = 'attest_refused_v0_slot_activation.ATTEST_REFUSED_V0_SLOT_ACTIVATION';

// The one activation decision shared by row admission and every later request
// resolution, so an old rejected row stops occupying the id at one block everywhere.
function activeAt(config = {}, blockIndex){
    return gateRegistry.activeAt(ACTIVATION, config['NETWORK'], config['COIN'], blockIndex, null);
}

module.exports = { activeAt, ACTIVATION };
