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
 * Cross-chain revive discriminator for EQUIV round identifiers.
 *
 ********************************************************************/

'use strict';

const crypto = require('node:crypto');
const gateRegistry = require('../gate_registry.js');

const REVIVE_DISCRIMINATOR_GATE =
    'consensus/cross_chain/revive_discriminator.REVIVE_DISCRIMINATOR_ACTIVATION';

function generation(value){
    const parsed = Number(value == null ? 0 : value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? String(parsed) : '0';
}

function active(row){
    return gateRegistry.activeAt(REVIVE_DISCRIMINATOR_GATE,
        row.network, null, Number(row.snapshot_block), null);
}

function generationRoundId(base, row, fields){
    const values = fields.map(field => generation(row[field]));
    if(!active(row) || values.every(value => value === '0')) return String(base);
    return String(base) + ':REVIVE:' + values.join(':');
}

function dexRoundId(row){
    return generationRoundId(row.match_id, row,
        ['a_push_generation', 'b_push_generation']);
}

function bridgeRoundId(row){
    return generationRoundId(row.transfer_id, row, ['push_generation']);
}

function callRoundId(row, phase){
    const base = 'XCALLROUND|' + phase + '|' + row.call_id;
    const generationAware = generationRoundId(base, row, ['push_generation']);
    return crypto.createHash('sha256').update(generationAware, 'utf8').digest('hex');
}

module.exports = {
    REVIVE_DISCRIMINATOR_GATE,
    active,
    generationRoundId,
    dexRoundId,
    bridgeRoundId,
    callRoundId,
};
