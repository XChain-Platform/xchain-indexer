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
 * XChain Indexer - Protocol gate rows (part 8).
 *
 ********************************************************************/

'use strict';

const { addGate, UNARMED } = require('./shared_rows.js');

// Reserve new names containing XCHAIN from this chain's activation height.
addGate('xchain_name_reserved_activation.XCHAIN_NAME_RESERVED_ACTIVATION', 'height', {
    mainnet: UNARMED,
    'BTC:mainnet': 982743,
    'LTC:mainnet': 3240640,
    'DOGE:mainnet': 6523921,
    testnet: UNARMED,
    'BTC:testnet': 169647,
    'LTC:testnet': 5207211,
    'DOGE:testnet': 68227557,
    regtest: 0,
});

// Charge existing contract fees in coin where the chain has no XCHAIN token.
addGate('contract_coin_fee_activation.CONTRACT_COIN_FEE_ACTIVATION', 'height', {
    mainnet: UNARMED,
    'BTC:mainnet': 982743,
    'LTC:mainnet': 3240640,
    'DOGE:mainnet': 6523921,
    testnet: UNARMED,
    'BTC:testnet': 169647,
    'LTC:testnet': 5207211,
    'DOGE:testnet': 68227557,
    regtest: 0,
});

// Let every leg of one SEND trigger the dispensers behind its own destination. Public
// networks use their own declared start heights.
addGate('dispenser_send_legs_activation.DISPENSER_SEND_LEGS_ACTIVATION', 'height', {
    mainnet: UNARMED,
    'BTC:mainnet': 982743,
    'LTC:mainnet': 3240640,
    'DOGE:mainnet': 6523921,
    testnet: UNARMED,
    'BTC:testnet': 169647,
    'LTC:testnet': 5207211,
    'DOGE:testnet': 68227557,
    regtest: 0,
});
