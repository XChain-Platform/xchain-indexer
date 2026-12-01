'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const { mintProvenRow } = require('../../../src/consensus/anchor_reward_derive/mint_row.js');
const CHANGES = require('../../../src/protocol_changes/changes_5.js');
const LEGACY_PINS = require('../../../src/consensus/anchor_reward_derive/legacy_reward_pins.json');

const ROW = { reward_type: 'anchor_bundle', round_reference: 10, snapshot_block: 10,
    publisher: 'AB', doge_anchor_txid: 'tx1', network: 'testnet' };
const PINS = [{ reward_type: 'anchor_bundle', round_reference: 10, snapshot_block: 10, publisher: 'ab', txid: 'tx1' }];
const TESTNET_HISTORY_READING_2026_10_20 = Object.freeze({
    attestation_count: 64,
    latest_attestation_time: 1792400035,
    latest_snapshot_block: 157002,
    legacy_reward_ids: [4, 5, 6],
});

function db(){
    let calls = [];
    return { calls, createValidatorReward(...a){ calls.push(a); return { id: 1 }; } };
}
const proof = { proveMined: async () => 'verified' };

describe('LEGACY_ANCHOR_REWARD_PIN', function(){
    it('is arm-neutral on mainnet, unarmed on regtest and armed after the recorded testnet history', function(){
        let row = CHANGES.find((c) => c[0] === 'LEGACY_ANCHOR_REWARD_PIN');
        assert.ok(row);
        let { UNARMED } = require('../../../src/protocol_changes/core.js');
        // row = [name, version, mainnet_time, testnet_time, regtest_time, mainnet_block, testnet_block, regtest_block]
        assert.strictEqual(row.length, 8);
        const sibling = CHANGES.find((c) => c[0] === 'ARCHIVE_REPLAY_WRAPPER_WATERMARK');
        assert.ok(sibling);
        assert.ok(row[2] === UNARMED || row[2] === 0, 'mainnet slot is either unarmed or armed from genesis');
        assert.strictEqual(row[2], sibling[2], 'mainnet slot follows the table arming state');
        assert.strictEqual(row[3], 1792454400);
        assert.strictEqual(new Date(row[3] * 1000).toISOString(), '2026-10-20T00:00:00.000Z');
        assert.ok(TESTNET_HISTORY_READING_2026_10_20.latest_attestation_time < row[3]);
        assert.strictEqual(TESTNET_HISTORY_READING_2026_10_20.attestation_count, 64);
        assert.strictEqual(TESTNET_HISTORY_READING_2026_10_20.latest_snapshot_block, 157002);
        assert.deepStrictEqual(LEGACY_PINS.map((pin) => pin.minted_on_testnet_btc.validator_reward_id),
            TESTNET_HISTORY_READING_2026_10_20.legacy_reward_ids);
        assert.strictEqual(row[4], UNARMED);
        assert.deepStrictEqual(row.slice(5), [0, 0, 0]);
    });
    it('mints a pinned tuple while the gate is off', async function(){
        let d = db();
        let r = await mintProvenRow(d, ROW, { blockIndex: 20, proof, minConfirmations: 1, amount: 5, legacyRewardPins: PINS });
        assert.ok(r);
        assert.strictEqual(d.calls.length, 1);
    });
    it('skips a pinned tuple once the gate is on', async function(){
        let d = db();
        let r = await mintProvenRow(d, ROW, { blockIndex: 20, proof, minConfirmations: 1, amount: 5,
            legacyAnchorRewardPin: true, legacyRewardPins: PINS });
        assert.strictEqual(r, false);
        assert.strictEqual(d.calls.length, 0);
    });
    it('mints an unpinned tuple with the gate on', async function(){
        let d = db();
        let r = await mintProvenRow(d, ROW, { blockIndex: 20, proof, minConfirmations: 1, amount: 5,
            legacyAnchorRewardPin: true, legacyRewardPins: [] });
        assert.ok(r);
        assert.strictEqual(d.calls.length, 1);
    });
    it('evaluates the gate through protocolChanges at the deriving block', async function(){
        let seen = [];
        let pc = { isEnabled: async (name, block) => { seen.push([name, block]); return block >= 20; } };
        let d = db();
        let r = await mintProvenRow(d, ROW, { blockIndex: 19, proof, minConfirmations: 1, amount: 5,
            protocolChanges: pc, legacyRewardPins: PINS });
        assert.ok(r);
        let r2 = await mintProvenRow(d, ROW, { blockIndex: 20, proof, minConfirmations: 1, amount: 5,
            protocolChanges: pc, legacyRewardPins: PINS });
        assert.strictEqual(r2, false);
        assert.strictEqual(d.calls.length, 1);
        assert.deepStrictEqual(seen, [['LEGACY_ANCHOR_REWARD_PIN', 19], ['LEGACY_ANCHOR_REWARD_PIN', 20]]);
    });
});
