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
 * The SHARED block, part 6 of 6: anchor bundle publication gates
 *
 * This file is a whole-file byte twin copied unchanged into five consumers:
 * xchain-indexer, xchain-sync, xchain-hub, xchain-explorer and xchain-sdk.
 * The identical bytes include the header, queue require, markers and rows.
 * Between the markers may live `addGate(key, unit, table)` calls with LITERAL
 * values (a table, a number, a string or literals joined by +, a RegExp, an
 * array), one call per row, at column zero, and comments. No require, no
 * computed value, nothing from outside the block but addGate, UNARMED and
 * UNPINNED. A regtest entry a venue arms from its environment is written
 * UNPINNED here and armed by the wrapper at registration (shared_rows.js), so
 * the marker-delimited body stays data.
 *
 * Rows are grouped by module stem in alphabetical order; a stem's rows keep
 * the order the module declared them. Keys never change (I4).
 *
 ********************************************************************/

'use strict';
const { addGate, UNARMED, UNPINNED } = require('./shared_rows.js');
// SHARED-GATES BEGIN
// Publish quorum-signed checkpoint supersession fields in an on-chain bundle section.
addGate('anchor_supersession_marker_activation.ANCHOR_SUPERSESSION_MARKER_ACTIVATION', 'height', {
    mainnet: UNARMED, testnet: UNARMED, regtest: UNARMED,
});
// Give the elected leader a stable daily due block before backup ranks unlock.
addGate('anchor_stable_due_activation.ANCHOR_STABLE_DUE_ACTIVATION', 'height', {
    mainnet: UNARMED, testnet: UNARMED, regtest: UNARMED,
});
// SHARED-GATES END
