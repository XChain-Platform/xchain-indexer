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
 **********************************************************************/

'use strict';

// Read the raw value, since a global BigInt.prototype.toJSON (xchain-sdk sets one) runs before the replacer.
function bigintAsString(key, value) {
    const raw = this[key];
    return typeof raw === 'bigint' ? raw.toString() : value;
}

function stringifyQueryPlan(plan) {
    return JSON.stringify(plan, bigintAsString);
}

module.exports = stringifyQueryPlan;
