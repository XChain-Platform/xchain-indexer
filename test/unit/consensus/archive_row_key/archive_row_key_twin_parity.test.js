'use strict';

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
 * src/consensus/archive_row/row_key.js is a byte twin of the hub row store's copy at
 * the same tail. The hub files every anchored archive leaf under the key that
 * module derives, and the hub-DB mirror refuses any leaf whose served row_key is
 * not the key this copy derives from the verified row_json. A one-sided edit
 * therefore does not fail loudly: the mirror starts refusing honest leaves. This
 * file is the same bytes in every consumer, so the guard holds in each of them.
 *
 * Skips where the hub is not checked out beside this repo, and fails instead
 * under XCHAIN_REQUIRE_SIBLINGS=1.
 **********************************************************************/

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');
const { siblingCheckout, skipOrFail } = require('../../../helpers/sibling_checkout.js');
const { rowKey } = require('../../../../src/consensus/archive_row/row_key.js');

// This repo's own copy, read straight out of this checkout, never judged as a sibling.
const OWN_COPY = path.resolve(__dirname, '..', '..', '..', '..', 'src', 'consensus', 'archive_row', 'row_key.js');
// The canonical copy the hub row store requires.
const CANONICAL = path.join(__dirname, '..', '..', '..', '..', '..', 'xchain-hub', 'src', 'consensus', 'archive_row', 'row_key.js');

describe('src/consensus/archive_row/row_key.js is the byte twin of the hub row store mapping', function () {

    it('this repo carries the module', function () {
        assert.strictEqual(fs.existsSync(OWN_COPY), true);
    });

    it('is byte-identical to xchain-hub/src/consensus/archive_row/row_key.js', function () {
        if (!skipOrFail(this, siblingCheckout(__dirname, CANONICAL), 'the archive row key twin guard')) return;
        assert.strictEqual(fs.readFileSync(OWN_COPY, 'utf8'), fs.readFileSync(CANONICAL, 'utf8'),
            'this repo\'s consensus/archive_row/row_key.js has drifted from the hub copy; edit ' +
            'xchain-hub/src/consensus/archive_row/row_key.js and copy it to every consumer at the same tail.');
    });

    it('derives the keys the row store files each kind under', function () {
        assert.strictEqual(rowKey('matches', { match_id: 'm1', amount: '1.5' }), '["m1"]');
        assert.strictEqual(rowKey('calls', { call_id: 'c1', phase: 2 }), '["c1","2"]');
        assert.strictEqual(rowKey('rewards', { reward_type: 'anchor', round_number: 7, validator_pubkey: 'ab', round_qualifier: '' }),
            '["anchor","7","ab",""]');
        assert.strictEqual(rowKey('bridge_transfers', { transfer_id: 't1' }), '["t1"]');
        assert.strictEqual(rowKey('policy_snapshots', { snapshot_id: 'p1' }), '["p1"]');
        assert.strictEqual(rowKey('list_snapshots', { snapshot_id: 'l1' }), '["l1"]');
        assert.strictEqual(rowKey('state_checkpoints', { chain: 'BTC', network: 'regtest', block_index: 100, checkpoint_seq: 4 }),
            '["BTC","regtest","100","4"]');
        assert.strictEqual(rowKey('price_snapshots', { round_number: 8, coin_pair: 'BTC/DOGE' }), '["8","BTC/DOGE"]');
        assert.strictEqual(rowKey('price_tombstones', { round_number: 9, coin_pair: 'LTC/DOGE' }), '["9","LTC/DOGE"]');
        assert.strictEqual(rowKey('capability_snapshots', { snapshot_block: 800000, capability: 'archive_publish',
            signing_pubkey: 'cd', source: 'stake' }), '["800000","archive_publish","cd","stake"]');
    });

    it('reads absent and null key fields as empty and stringifies every other value', function () {
        assert.strictEqual(rowKey('calls', { call_id: null }), '["",""]');
        assert.strictEqual(rowKey('matches', { match_id: { a: 1 } }), '["[object Object]"]');
        assert.strictEqual(rowKey('matches', { match_id: [1, [2, 3]] }), '["1,2,3"]');
        assert.strictEqual(rowKey('matches', { match_id: -0 }), '["0"]');
        assert.strictEqual(rowKey('matches', { match_id: 'rocket \u{1F680}' }), '["rocket \u{1F680}"]');
    });

    it('refuses an unknown kind and a key over 512 characters', function () {
        assert.throws(() => rowKey('not_a_kind', { match_id: 'm1' }));
        assert.throws(() => rowKey('matches', { match_id: 'x'.repeat(509) }), /exceeds 512 characters/);
        assert.strictEqual(rowKey('matches', { match_id: 'x'.repeat(508) }).length, 512);
    });
});
