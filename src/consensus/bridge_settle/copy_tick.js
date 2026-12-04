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
 ********************************************************************/

'use strict';

const gateRegistry = require('../gate_registry.js');

const BRIDGE_TICK_HARDENING_KEY =
    'bridge_tick_hardening_activation.BRIDGE_TICK_HARDENING_ACTIVATION';

function bridgeTickHardeningActive(ctx){
    return gateRegistry.activeAt(BRIDGE_TICK_HARDENING_KEY,
        ctx.network, ctx.coin, ctx.blockIndex, null);
}

// Answer whether the one-level bridged copy can be represented by the token table.
function bridgeCopyTickStorable(origin, nativeTick, maxTickLength){
    const name = String(nativeTick);
    const copy = String(origin) + '.' + name;
    const configured = Number(maxTickLength);
    const limit = Number.isSafeInteger(configured) && configured > 0 ? configured : 250;
    return name.indexOf('.') === -1 && copy.length <= limit;
}

module.exports = { BRIDGE_TICK_HARDENING_KEY, bridgeTickHardeningActive, bridgeCopyTickStorable };
