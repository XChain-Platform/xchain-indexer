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
 ********************************************************************/

'use strict';

const gateRegistry = require('../gate_registry');

const TRANSFERS_CLOSED_KEY =
    'cross_chain_transfers_closed_activation.CROSS_CHAIN_TRANSFERS_CLOSED_ACTIVATION';

function crossChainTransfersClosed(config, blockIndex){
    return gateRegistry.activeAt(
        TRANSFERS_CLOSED_KEY, config['NETWORK'], config['COIN'], Number(blockIndex), null);
}

module.exports = { TRANSFERS_CLOSED_KEY, crossChainTransfersClosed };
