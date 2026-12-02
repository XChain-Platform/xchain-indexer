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
 * getlatestanchor request validation and row mapping.
 *
 ********************************************************************/

'use strict';

const rpcParams = require('../../../api/rpc/params.js');
const { ANCHOR_KEY_MAX_LENGTH } = require('../../../db/anchor_sql.js');
const { fitsUtf8mb3 } = require('../../../db/utf8mb3.js');

const USABLE_ANCHOR_STATUSES = new Set(['valid', 'unverified']);

// Validate the checkpoint network against the anchor_actions.network column.
function validateLatestAnchorParams({ network }) {
    let parsed = rpcParams.string(network,
        { name: 'network', maxLength: ANCHOR_KEY_MAX_LENGTH.network, required: true });
    if (parsed.error)
        return { ok: false, error: 'network is a required string' };
    let result = { ok: true, network: parsed.value };
    // Supplementary characters cannot occur in the table's utf8mb3 key column.
    if (!fitsUtf8mb3(parsed.value)) result.unmatchable = true;
    return result;
}

// Map the first usable row to the dashboard wire shape.
function buildLatestAnchorResponse(network, rows) {
    let list = Array.isArray(rows) ? rows : [];
    let row = list.find(candidate => candidate && USABLE_ANCHOR_STATUSES.has(candidate.status));
    if (!row) return { exists: false, network };
    return {
        exists: true,
        network,
        tx_hash: String(row.tx_hash).toLowerCase(),
        block_index_doge: Number(row.block_index_doge),
        block_time: Number(row.block_time),
        status: row.status
    };
}

module.exports = { validateLatestAnchorParams, buildLatestAnchorResponse };
