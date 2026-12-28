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

const gateRegistry = require('../gate_registry');

const OFFERS_CLOSED_KEY = 'cross_chain_offers_closed_activation.CROSS_CHAIN_OFFERS_CLOSED_ACTIVATION';

// Whether this chain refuses new cross-chain ORDER and SWAP offers at `blockIndex`. Read by the
// two create paths and by the open-offer list the hubs match from. The settlement pass must never
// read it: a match signed before the height is paid on the other chain whatever this chain does.
function crossChainOffersClosed(config, blockIndex){
    return gateRegistry.activeAt(OFFERS_CLOSED_KEY, config['NETWORK'], config['COIN'], Number(blockIndex), null);
}

module.exports = { OFFERS_CLOSED_KEY, crossChainOffersClosed };
