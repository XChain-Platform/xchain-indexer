/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('./gate_registry');

const KEY = 'order_complete_residual_refund_activation.ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION';
const ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION = gateRegistry.copy(KEY);

function isOrderResidualRefundActive(height, network, coin){
    return gateRegistry.activeAt(KEY, network, coin, height, null);
}

function active(config, data){
    return isOrderResidualRefundActive(data['BLOCK_INDEX'], config['NETWORK'], config['COIN']);
}

module.exports = { ORDER_COMPLETE_RESIDUAL_REFUND_ACTIVATION, active, isOrderResidualRefundActive };
