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
 * Indexer-only registry rows, part 8, registered after gates_7.js.
 *
 ********************************************************************/

'use strict';

const { addGate, UNARMED, UNPINNED } = require('./shared_rows.js');

// Keep capability coverage holds fail-closed after the processing-chain flag day. Mainnet
// and testnet remain unarmed until every indexer can take the same liveness boundary.
addGate('capability_coverage_fail_closed_activation.CAPABILITY_COVERAGE_FAIL_CLOSED_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': UNARMED, 'LTC:mainnet': UNARMED, 'DOGE:mainnet': UNARMED,
    testnet: UNARMED, 'BTC:testnet': UNARMED, 'LTC:testnet': UNARMED, 'DOGE:testnet': UNARMED,
    regtest: 0,
});

// Refuse non-positive same-chain SWAP balance asks and prevent old non-positive offers from matching.
addGate('swap_positive_balance_amounts_activation.SWAP_POSITIVE_BALANCE_AMOUNTS_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': UNARMED, 'LTC:mainnet': UNARMED, 'DOGE:mainnet': UNARMED, testnet: UNARMED, 'BTC:testnet': UNARMED, 'LTC:testnet': UNARMED, 'DOGE:testnet': UNARMED, regtest: 0 });

// Refuse a VOTE v0 poll that sets DECIDE_THRESHOLD and ends more than MAX_DECIDE_POLL_BLOCKS
// after its creation block. Read at the create's own block, so a poll already open keeps running.
addGate('vote_decide_horizon_activation.VOTE_DECIDE_HORIZON_ACTIVATION', 'height', {
    mainnet: UNARMED, 'BTC:mainnet': UNARMED, 'LTC:mainnet': UNARMED, 'DOGE:mainnet': UNARMED,
    testnet: UNARMED, 'BTC:testnet': UNARMED, 'LTC:testnet': UNARMED, 'DOGE:testnet': UNARMED,
    regtest: 0,
});

// Expose the VM's chain-aware native payment-address validator to contracts. The
// processing chain and network select the address parameters. Live networks stay
// unarmed until an operator names coordinated activation heights.
addGate('vm_payable_address_heights.VM_PAYABLE_ADDRESS_ACTIVATION', 'height', {
    mainnet: UNARMED,
    'BTC:mainnet': UNARMED,
    'LTC:mainnet': UNARMED,
    'DOGE:mainnet': UNARMED,
    testnet: UNARMED,
    'BTC:testnet': UNARMED,
    'LTC:testnet': UNARMED,
    'DOGE:testnet': UNARMED,
    regtest: 0,
});

// Bind ownership escrow release to the offer that currently holds the gate.
addGate('ownership_escrow_holder_activation.OWNERSHIP_ESCROW_HOLDER_ACTIVATION', 'height', {
    mainnet: UNARMED,
    'BTC:mainnet': UNARMED,
    'LTC:mainnet': UNARMED,
    'DOGE:mainnet': UNARMED,
    'BTC:testnet': UNARMED,
    'LTC:testnet': UNARMED,
    'DOGE:testnet': UNARMED,
    testnet: UNARMED,
    regtest: 0,
});

// Charge a contract for the memory its values take before they are made, so a run spends its
// gas before it can exhaust the isolate. The VM may only be armed on a chain where every
// function a contract can reach there has a price. Live networks stay unarmed until an
// operator names coordinated activation heights. MUST equal xchain-vm ALLOCATION_METER_ACTIVATION.
addGate('vm_allocation_meter_activation.VM_ALLOCATION_METER_ACTIVATION', 'height', {
    mainnet: UNARMED,
    'BTC:mainnet': UNARMED,
    'LTC:mainnet': UNARMED,
    'DOGE:mainnet': UNARMED,
    testnet: UNARMED,
    'BTC:testnet': UNARMED,
    'LTC:testnet': UNARMED,
    'DOGE:testnet': UNARMED,
    regtest: 0,
});

// VM exact-arithmetic height map. Live networks are not yet pinned; the VM
// resolver activates it from regtest genesis.
addGate('vm_math_exact_arith_activation.VM_MATH_EXACT_ARITH_ACTIVATION', 'height', {
    'BTC:mainnet': UNPINNED, 'LTC:mainnet': UNPINNED, 'DOGE:mainnet': UNPINNED,
    'BTC:testnet': UNPINNED, 'LTC:testnet': UNPINNED, 'DOGE:testnet': UNPINNED,
});

// Suppress oversized VM returns without rolling back a successful run. The VM
// emits the flag this row makes consensus-visible; XEXEC keeps state and reports
// payload_too_large, while controller guards deny and manifest reads fail.
// MUST equal xchain-vm RETURN_OVERSIZE_ACTIVATION.
addGate('return_oversize_heights.RETURN_OVERSIZE_ACTIVATION', 'height', {
    'BTC:mainnet': UNARMED, 'LTC:mainnet': UNARMED, 'DOGE:mainnet': UNARMED,
    'BTC:testnet': UNARMED, 'LTC:testnet': UNARMED, 'DOGE:testnet': UNARMED,
    testnet: UNARMED,
    regtest: 0,
});
