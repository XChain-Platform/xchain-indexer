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
 * Indexer-only registry rows, part 7, registered in order after gates_6.js.
 * Append new rows here while the file remains within the size limit.
 *
 ********************************************************************/

'use strict';

const { addGate, UNARMED, UNPINNED } = require('./shared_rows.js');

// Require a signing-key ownership proof on actions that claim a new key.
addGate('stake_key_proof_activation.STAKE_KEY_PROOF_ACTIVATION', 'height', {
    mainnet: 0,
    'BTC:testnet': 165450,
    'LTC:testnet': 5155700,
    'DOGE:testnet': 68153400,
    testnet: 165450,
    regtest: 0,
});
// The five rows below arm mainnet for 1.0.2 at BTC 981500, with LTC 3235500 and DOGE
// 6512500 at the same instant (each tip plus 2405 BTC blocks at 144, 576 and 1440 a
// day), so every indexer records a boundary still ahead of its own tip.

// Testnet arms the same five rows at BTC 166100, LTC 5162100 and DOGE 68162700, sized
// 2026-12-09 from the testnet tips plus the roll window.

// Verify BTC dispatch signatures against the buried local stake snapshot. DOGE and LTC
// readers keep the declared mirror label; their keys set only the recorded boundary.
addGate('dispatch_quorum.DISPATCH_SNAPSHOT_BURIAL_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': 166100,
    'LTC:testnet': 5162100,
    'DOGE:testnet': 68162700,
    testnet: UNARMED,
    regtest: 0,
});

// Consume assembled chunk groups once and validate their decoded-byte fees before VM
// admission. Read at the processing chain's own block index.
addGate('deploy_chunk_group_activation.DEPLOY_CHUNK_GROUP_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': 166100,
    'LTC:testnet': 5162100,
    'DOGE:testnet': 68162700,
    testnet: UNARMED,
    regtest: 0,
});

// Bind digest-bearing archive wrappers to their decompressed JSON, read at the wrapper's
// BTC snapshot on every chain; the LTC and DOGE keys set only the recorded boundary.
addGate('archive_body_digest_activation.ARCHIVE_BODY_DIGEST_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': 166100,
    'LTC:testnet': 5162100,
    'DOGE:testnet': 68162700,
    testnet: UNARMED,
    regtest: 0,
});

// Bound synthetic order, swap and dispenser expiries processed in one block.
addGate('protocol/constants.ORDER_EXPIRY_MAX_PER_BLOCK', 'constant', 25);

// Activate the deterministic expiry prefix, read at the processing chain's own block index.
addGate('order_expiry_cap_activation.ORDER_EXPIRY_CAP_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': 166100,
    'LTC:testnet': 5162100,
    'DOGE:testnet': 68162700,
    testnet: UNARMED,
    regtest: 0,
});

// Carry the signed admission map when a higher-generation bridge transfer revives, read
// at the BTC snapshot on every chain; the LTC and DOGE keys set only the recorded boundary.
addGate('bridge_revive_admission.BRIDGE_REVIVE_ADMISSION_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    'BTC:testnet': 166100,
    'LTC:testnet': 5162100,
    'DOGE:testnet': 68162700,
    testnet: UNARMED,
    regtest: 0,
});

// Expose deposits made by the execution's true source earlier in its transaction
// as a read-only VM payment context. Read at the processing chain's own block index,
// so mainnet arms for 1.0.2 at BTC 981500 with LTC 3235500 and DOGE 6512500 at the
// same instant, each boundary still ahead of its own chain's tip.
addGate('transaction_payment_activation.TRANSACTION_PAYMENT_ACTIVATION', 'height', {
    mainnet: 981500,
    'BTC:mainnet': 981500,
    'LTC:mainnet': 3235500,
    'DOGE:mainnet': 6512500,
    testnet: 0,
    regtest: 0,
});
