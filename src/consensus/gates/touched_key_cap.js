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
 * The cap on ledger keys one fan-out transaction may touch. SEND, AIRDROP,
 * DIVIDEND and SWEEP each count their own legs against it, and a BATCH
 * counts the wire legs of all its SEND sub-commands together.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../gate_registry');

const TOUCHED_KEY_CAP_GATE = 'touched_key_cap_activation.TOUCHED_KEY_CAP_ACTIVATION';
const TOUCHED_KEY_CAP_DEACTIVATION = 'touched_key_cap_deactivation.TOUCHED_KEY_CAP_DEACTIVATION';
const MAX_TOUCHED_KEYS_PER_TX = gateRegistry.get('touched_key_cap_activation.MAX_TOUCHED_KEYS_PER_TX');

// Apply the cap only inside its historical activation and deactivation interval.
function touchedKeyCapActive(config, blockIndex){
    let args = [config['NETWORK'], config['COIN'], Number(blockIndex), null];
    return gateRegistry.activeAt(TOUCHED_KEY_CAP_GATE, ...args) &&
        !gateRegistry.activeAt(TOUCHED_KEY_CAP_DEACTIVATION, ...args);
}

// A count over the cap refuses the whole action; the gate is read only when the count is over.
function overTouchedKeyCap(config, blockIndex, count){
    return count > MAX_TOUCHED_KEYS_PER_TX && touchedKeyCapActive(config, blockIndex);
}

module.exports = { TOUCHED_KEY_CAP_GATE, TOUCHED_KEY_CAP_DEACTIVATION,
    MAX_TOUCHED_KEYS_PER_TX, touchedKeyCapActive, overTouchedKeyCap };
