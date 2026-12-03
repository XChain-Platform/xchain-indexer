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
 * XChain Indexer - Stored address identity comparison for ownership checks
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../../../consensus/gate_registry');

const ADDRESS_IDENTITY_POLICY_KEY = 'address_identity_policy_activation.ADDRESS_IDENTITY_POLICY_ACTIVATION';

// Answer whether two address strings name one index_addresses row. An exact match needs no
// read; below activation any other pair differs, as the legacy string comparison did. Once
// armed, differing spellings compare their collated row ids, and a missing row never matches.
async function isSameStoredAddress(db, left, right, blockIndex, config=db.config){
    if(left == right)
        return true;
    if(!gateRegistry.activeAt(ADDRESS_IDENTITY_POLICY_KEY, config['NETWORK'], config['COIN'], blockIndex, null))
        return false;
    // A ^<id> reference resolves to a row by number, never by spelling, so it never matches here.
    if(typeof left !== 'string' || typeof right !== 'string' || !left || !right || left[0] === '^' || right[0] === '^')
        return false;
    const [leftId, rightId] = await Promise.all([db.getAddressId(left), db.getAddressId(right)]);
    if(leftId === null || leftId === undefined || rightId === null || rightId === undefined)
        return false;
    return Number(leftId) === Number(rightId);
}

module.exports = { isSameStoredAddress };
