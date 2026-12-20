// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

const gateRegistry = require('../../consensus/gate_registry.js');
const { UNARMED } = require('../../protocol_changes/core.js');

const FOLD_GATE = 'anchor_fold_activation.ANCHOR_FOLD_ACTIVATION';

function archiveHeadPickPredicate(alias) {
    return alias + '.match_batch_seq IS NOT NULL AND (' +
        alias + '.version = 1 OR (' + alias + '.version = 3 AND ' +
        alias + '.chain IS NULL AND ' + alias + '.block_index_doge >= ?))';
}

// Form-2 heads are complete in their own row and never bind to a v2
// continuation. Readers that join a head to chunk rows must add this predicate;
// general archive-head readers continue to accept both legacy and root forms.
function chunkedArchiveHeadPredicate(alias) {
    return alias + '.row_root IS NULL';
}

function isRootArchiveHead(row) {
    return row != null && row.row_root != null;
}

// `coin` is optional for network-only callers; DOGE-height readers supply DOGE.
function foldArchiveHeadFloor(network, coin) {
    const table = gateRegistry.get(FOLD_GATE);
    if(typeof network !== 'string')
        return UNARMED;
    const coinKey = coin + ':' + network;
    const floor = coin !== null && coin !== undefined &&
        Object.prototype.hasOwnProperty.call(table, coinKey)
        ? table[coinKey]
        : Object.prototype.hasOwnProperty.call(table, network)
            ? table[network] : undefined;
    return (typeof floor === 'number' && Number.isFinite(floor)) ? floor : UNARMED;
}

module.exports = { archiveHeadPickPredicate, chunkedArchiveHeadPredicate, foldArchiveHeadFloor, isRootArchiveHead };
