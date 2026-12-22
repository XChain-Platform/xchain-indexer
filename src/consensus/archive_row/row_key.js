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
 * Archive row key: the lookup key an anchored archive row is stored under.
 *
 * The row store derives each leaf's key from the row with this mapping, and a
 * mirror re-derives it from the verified row_json the same way before it indexes
 * the key, since no leaf hash covers the key itself. Every carrier holds these
 * exact bytes at this tail; a one-sided edit makes mirrors refuse honest leaves.
 *
 ********************************************************************/

'use strict';

function value(row, names) {
    return names.map(name => row && row[name] != null ? String(row[name]) : '');
}

function rowKey(kind, row) {
    const keys = {
        matches: ['match_id'], calls: ['call_id', 'phase'],
        rewards: ['reward_type', 'round_number', 'validator_pubkey', 'round_qualifier'],
        bridge_transfers: ['transfer_id'], policy_snapshots: ['snapshot_id'],
        state_checkpoints: ['chain', 'network', 'block_index', 'checkpoint_seq'],
        price_snapshots: ['round_number', 'coin_pair'],
        price_tombstones: ['round_number', 'coin_pair'], list_snapshots: ['snapshot_id'],
        capability_snapshots: ['snapshot_block', 'capability', 'signing_pubkey', 'source']
    };
    const key = JSON.stringify(value(row, keys[kind]));
    if (key.length > 512) throw new Error('archive row key exceeds 512 characters');
    return key;
}

module.exports = { rowKey };
