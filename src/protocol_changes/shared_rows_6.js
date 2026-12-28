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
 * The SHARED block, part 6 of 6: anchor bundle publication gates,
 * then the contract engine rules that start together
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
// End of the Bitcoin-answer era that ATTEST_CHAIN_RESPONSE_ACTIVATION starts: a request is judged the
// Bitcoin way only when start <= its BTC block < end. At or above the end it takes the mirror path and
// its record goes in the hourly Dogecoin batch. Attestations never go on Bitcoin.
addGate('attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_END', 'height', {
    'BTC:mainnet': UNARMED,
    mainnet: UNARMED,
    'BTC:testnet': 169121,
    testnet: UNARMED,
    regtest: UNARMED,
});
// Refuse a contract whose metered text is over a fixed limit. Without it one such DEPLOY
// halts every node of the chain, so arm it no later than the chain's first contract block.
// The VM refuses to load unless a chain has this row, the allocation meter row and the
// native depth row or none of them, and this one no later than the other two. MUST equal
// xchain-vm METERED_SIZE_LIMIT_ACTIVATION.
addGate('metered_size_limit_heights.METERED_SIZE_LIMIT_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});
// Charge a contract for the memory its values take before they are made, so a run spends its
// gas before it can exhaust the isolate. The VM may only be armed on a chain where every
// function a contract can reach there has a price. Public chains use the v1.0.13 heights.
// MUST equal xchain-vm ALLOCATION_METER_ACTIVATION.
addGate('vm_allocation_meter_activation.VM_ALLOCATION_METER_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});
// Keep every harness step on functions a contract cannot replace, and bound nested values and
// nested builtin calls by one fixed count, so a contract ends the same way on every host. The VM
// refuses to load unless this row and the allocation meter row name the same heights and the
// metered size limit row names those or lower ones. Public chains use the v1.0.13 heights.
// MUST equal xchain-vm NATIVE_DEPTH_ACTIVATION.
addGate('vm_native_depth_activation.VM_NATIVE_DEPTH_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
    testnet: UNARMED, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
    regtest: 0,
});
// SHARED-GATES END
