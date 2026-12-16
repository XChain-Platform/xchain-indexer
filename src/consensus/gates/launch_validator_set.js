/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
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

const registry = require('../gate_registry.js');

const ACTIVATION_KEY = 'launch_validator_set.LAUNCH_VALIDATOR_SET_ACTIVATION';
const LIFT_KEY = 'launch_validator_set.LAUNCH_VALIDATOR_SET_LIFT_HEIGHT';
const PUBKEYS_KEY = 'launch_validator_set.MAINNET_LAUNCH_VALIDATOR_PUBKEYS';

const LAUNCH_VALIDATOR_SET_ACTIVATION = registry.get(ACTIVATION_KEY);
const LAUNCH_VALIDATOR_SET_LIFT_HEIGHT = registry.get(LIFT_KEY);
const MAINNET_LAUNCH_VALIDATOR_PUBKEYS = registry.get(PUBKEYS_KEY);

function isLaunchValidatorSetActive(config, blockIndex){
    let network = config && config['NETWORK'];
    if(network === 'testnet' || network === 'regtest') return false;
    let height;
    try { height = parseInt(blockIndex); } catch (_) { height = NaN; }
    if(network === 'mainnet' && !Number.isFinite(height)) return true;
    return registry.activeAt(ACTIVATION_KEY, network, 'BTC', blockIndex, null) &&
        !registry.activeAt(LIFT_KEY, network, 'BTC', blockIndex, null);
}

function launchValidatorPubkeys(){
    return registry.get(PUBKEYS_KEY).map(pubkey => String(pubkey).toLowerCase());
}

function isLaunchValidator(config, blockIndex, pubkey){
    if(!isLaunchValidatorSetActive(config, blockIndex)) return true;
    return launchValidatorPubkeys().includes(String(pubkey).toLowerCase());
}

// Build a bound SQL predicate for a pubkey text column or its indexed id.
function sqlFilter(config, blockIndex, column, idColumn){
    if(!isLaunchValidatorSetActive(config, blockIndex)) return { clause: '', args: [] };
    let pubkeys = launchValidatorPubkeys();
    let marks = pubkeys.map(() => '?').join(', ');
    let expression = idColumn
        ? column + ' IN (SELECT id FROM index_pubkeys WHERE pubkey IN (' + marks + '))'
        : column + ' IN (' + marks + ')';
    return { clause: ' AND ' + expression, args: pubkeys };
}

module.exports = {
    LAUNCH_VALIDATOR_SET_ACTIVATION,
    LAUNCH_VALIDATOR_SET_LIFT_HEIGHT,
    MAINNET_LAUNCH_VALIDATOR_PUBKEYS,
    isLaunchValidatorSetActive,
    launchValidatorPubkeys,
    isLaunchValidator,
    sqlFilter,
};
