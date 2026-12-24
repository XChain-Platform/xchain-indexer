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
 * test/unit/security_patterns/helpers/valid_reach.js
 *
 * How far the halt guard drives each registry member, stated so that a member it cannot
 * drive is named with its reason rather than passing unseen. Both maps are checked in both
 * directions: an unlisted shallow member fails, and an entry that is no longer true fails.
 *
 ********************************************************************/

'use strict';

const SYNTHESIZED = 'synthesized by a block pass from stored state; the wire form is driven for throws only';

// Dispatched actions that declare no wire format.
const FORMATLESS = Object.freeze({
    BET_EXPIRE:       SYNTHESIZED,
    COINPAY_EXPIRE:   SYNTHESIZED,
    DISPENSER_CLOSE:  SYNTHESIZED,
    DISPENSER_EXPIRE: SYNTHESIZED,
    DISPENSE:         'synthesized from a coin payment to a registered dispenser',
    ORDER_EXPIRE:     SYNTHESIZED,
    ORDER_MATCH:      SYNTHESIZED,
    SWAP_EXPIRE:      SYNTHESIZED,
    SWAP_MATCH:       SYNTHESIZED,
    CROSS_SETTLE:     'synthesized from a mirrored cross-chain match',
    UNKNOWN:          'the fallback for an action name no handler claims',
    XEXEC:            'synthesized from a mirrored cross-chain call',
});

const STORED = 'refers to a stored row (an action, stake, poll, list, contract, provider or bridge entry) the empty store does not hold';
const SYSTEM = 'system-synthesized or VM-emitted only, so the wire form is refused whole';
const SIGNED = 'needs a signed quorum, equivocation pair or rail window the harness cannot produce';
const SHAPED = 'needs a structured field value (an outcome or address list, a supply lock, a key) outside the ordinary value pool';
const SILENT = 'the transaction entry returns no status for this format in any profile';

// Declared formats no ordinary wire drives to valid or pending in any profile.
const NEVER_VALID = Object.freeze({
    'ADDRESS v1': STORED,   'ISSUE v6': STORED,     'AIRDROP v0': STORED,   'AIRDROP v2': STORED,
    'AIRDROP v3': STORED,   'BET v1': STORED,       'DEPOSIT v0': STORED,   'WITHDRAW v0': STORED,
    'DISPENSER v1': STORED, 'LIST v1': STORED,      'LIST v2': STORED,      'LIST v3': STORED,
    'ORDER v1': STORED,     'SWAP v1': STORED,      'VOTE v1': STORED,      'STAKE v2': STORED,
    'STAKE v3': STORED,     'UNSTAKE v0': STORED,   'UNSTAKE v1': STORED,   'DELEGATE v0': STORED,
    'DELEGATE v1': STORED,  'DELEGATE v3': STORED,  'COLLECT v0': STORED,   'ATTEST v3': STORED,
    'XBRIDGE v3': STORED,   'XBRIDGE v4': STORED,   'NODEPROOF v0': STORED, 'FILE v2': STORED,
    'ATTEST v0': SYSTEM,    'ATTEST v2': SYSTEM,    'VOTE v2': SYSTEM,      'XCALL v0': SYSTEM,
    'XCALL v2': SYSTEM,     'BATCH v0': SYSTEM,     'XBRIDGE v1': SYSTEM,
    'PRICE v0': SIGNED,     'ANCHOR v0': SIGNED,    'ANCHOR v1': SIGNED,    'ANCHOR v2': SIGNED,
    'ANCHOR v3': SIGNED,    'ANCHOR v4': SIGNED,    'ROLLCALL v0': SIGNED,  'ROLLCALL v1': SIGNED,  'SLASH v0': SIGNED,
    'ATTEST v1': SIGNED,    'ATTEST v5': SIGNED,    'ATTEST v6': SIGNED,    'ATTEST v7': SIGNED,
    'BET v0': SHAPED,       'BET v2': SHAPED,       'BET v3': SHAPED,       'BET v4': SHAPED,
    'DISPENSER v2': SHAPED, 'ORDER v2': SHAPED,     'SWAP v2': SHAPED,      'ISSUE v0': SHAPED,
    'AIRDROP v1': SHAPED,   'EXECUTE v0': SHAPED,   'DELEGATE v2': SHAPED,  'PRICE v1': SHAPED,
    'COINPAY v0': SILENT,   'ATTEST v4': SILENT,
});

module.exports = { FORMATLESS, NEVER_VALID };
