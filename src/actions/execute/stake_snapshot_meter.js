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
 * Meter contract-stake snapshot rows before loading and aggregating them.
 ********************************************************************/

'use strict';

const gateRegistry = require('../../consensus/gate_registry.js');

const ACTIVATION = 'stake_snapshot_meter_activation.STAKE_SNAPSHOT_METER_ACTIVATION';

function activeAt(config, blockIndex) {
    return gateRegistry.activeAt(
        ACTIVATION, config['NETWORK'], config['COIN'], Number(blockIndex), null);
}

function rowGas(config) {
    const gas = config && config['GAS_SCHEDULE'] && config['GAS_SCHEDULE']['VM_STATE_READ'];
    if(!Number.isInteger(gas) || gas <= 0)
        throw new Error('GAS_SCHEDULE.VM_STATE_READ missing or invalid for stake snapshot metering');
    return gas;
}

async function meterStakeSnapshot(contractIndex, blockIndex, slashWindowActive, ceiling) {
    if(!activeAt(this.config, blockIndex))
        return { gasCost: 0, vmCeiling: ceiling, exhausted: false };

    const rows = await this.indexerDb.getContractStakeRowCountForVM(
        contractIndex, blockIndex, slashWindowActive);
    if(!Number.isSafeInteger(rows) || rows < 0)
        throw new Error('contract stake snapshot row count is not a non-negative safe integer');
    if(!Number.isSafeInteger(ceiling) || ceiling <= 0)
        throw new Error('contract stake snapshot gas ceiling is not a positive safe integer');

    const perRow = rowGas(this.config);
    const affordableRows = Math.floor((ceiling - 1) / perRow);
    if(rows > affordableRows)
        return { gasCost: ceiling, vmCeiling: 0, exhausted: true };

    const gasCost = rows * perRow;
    return { gasCost, vmCeiling: ceiling - gasCost, exhausted: false };
}

module.exports = { ACTIVATION, meterStakeSnapshot };
