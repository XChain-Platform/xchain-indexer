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

const assert = require('assert');
const AnchorProofClient = require('../../../../src/consensus/doge_peer_clients/anchor_proof_client.js');
const { judgeAnchors } = require('../../../../src/consensus/doge_peer_clients/anchor_proof_client/binding.js');
const gateRegistry = require('../../../../src/consensus/gate_registry.js');

const GATE = 'anchor_replay_status_node_class_activation.ANCHOR_REPLAY_STATUS_NODE_CLASS_ACTIVATION';
const TXID = 'ab'.repeat(32);
const SNAP = 150208;
const STALE_CHECKPOINT = 'invalid: CHECKPOINT_SEQ (stale; replay of an older checkpoint)';
const STALE_SECTION = 'invalid: SECTION 1 CHECKPOINT_SEQ (stale; replay of an older checkpoint)';
const STALE_BATCH = 'invalid: MATCH_BATCH_SEQ (stale; replay of an older archive batch)';

function head(overrides) {
    return Object.assign({
        status: 'valid', version: 1, action_index: 0,
        checkpoint_chain: 'BTC', checkpoint_network: 'regtest',
        block_index: 500, checkpoint_seq: 99, snapshot_block: 900,
        publisher: 'aa'.repeat(32), match_batch_seq: 12,
        block_index_doge: 100, confirmations: 60
    }, overrides || {});
}

function section(overrides) {
    return Object.assign({
        status: 'valid', version: 0, action_index: 0,
        checkpoint_chain: 'BTC', checkpoint_network: 'regtest',
        block_index: SNAP, checkpoint_seq: SNAP, snapshot_block: SNAP,
        publisher: 'aa'.repeat(32), match_batch_seq: null,
        block_index_doge: 100, confirmations: 60
    }, overrides || {});
}

function archiveReward(overrides) {
    return Object.assign({
        txid: TXID, rewardType: 'anchor_archive', roundReference: 12,
        snapshotBlock: 900, publisher: 'aa'.repeat(32),
        network: 'regtest', minConfirmations: 60
    }, overrides || {});
}

function bundleReward(overrides) {
    return archiveReward(Object.assign({
        rewardType: 'anchor_bundle', roundReference: SNAP, snapshotBlock: SNAP
    }, overrides || {}));
}

describe('stale-replay statuses as node-class verdicts @regression @tier2', function () {
    for (const stale of [STALE_CHECKPOINT, STALE_BATCH]) {
        it('binds a buried v1 head stamped "' + stale.slice(0, 30) + '" once replayNodeClass is true', function () {
            assert.strictEqual(judgeAnchors([head({ status: stale })], archiveReward({ replayNodeClass: true })), 'verified');
        });
    }

    it('binds a buried v0 section and a v3 fold section stamped stale once replayNodeClass is true', function () {
        const reward = bundleReward({ replayNodeClass: true });
        assert.strictEqual(judgeAnchors([section({ status: STALE_CHECKPOINT })], reward), 'verified');
        assert.strictEqual(judgeAnchors([section({ status: STALE_SECTION })], reward), 'verified');
    });

    it('keeps the deterministic reject below the gate for any value but an exact true', function () {
        for (const flag of [undefined, false, 'true', 1]) {
            assert.strictEqual(judgeAnchors([head({ status: STALE_CHECKPOINT })], archiveReward({ replayNodeClass: flag })), 'rejected');
            assert.strictEqual(judgeAnchors([section({ status: STALE_SECTION })], bundleReward({ replayNodeClass: flag })), 'rejected');
        }
    });

    it('still rejects every other decoded-invalid status above the gate', function () {
        for (const status of ['invalid: VERSION (unknown)', 'invalid: SECTION 0 SNAPSHOT_BLOCK (format)']) {
            assert.strictEqual(judgeAnchors([head({ status })], archiveReward({ replayNodeClass: true })), 'rejected');
        }
    });

    it('keys the memo on replayNodeClass so one verdict never answers for the other', async function () {
        const c = new AnchorProofClient({ COIN: 'BTC', NETWORK: 'regtest' }, { url: 'http://x.invalid' });
        let calls = 0;
        c.fetch = async () => { calls++; return { exists: true, anchors: [head({ status: STALE_CHECKPOINT })] }; };
        assert.strictEqual(await c.proveMined(archiveReward()), 'rejected');
        assert.strictEqual(await c.proveMined(archiveReward({ replayNodeClass: true })), 'verified');
        assert.strictEqual(await c.proveMined(archiveReward()), 'rejected');
        assert.strictEqual(await c.proveMined(archiveReward({ replayNodeClass: true })), 'verified');
        assert.strictEqual(calls, 2, 'one DOGE read per replayNodeClass value, then memoized');
        assert.notStrictEqual(c.memoKey(TXID, archiveReward()), c.memoKey(TXID, archiveReward({ replayNodeClass: true })));
    });
});

describe('stale-replay statuses at the fold-term screen and the old-peer header @regression @tier2', function () {
    it('binds a stale-stamped archive head through judge where the fold-term screen is unarmed', function () {
        const c = new AnchorProofClient({ COIN: 'BTC', NETWORK: 'regtest' }, { url: 'http://x.invalid' });
        const rows = [head({ status: STALE_CHECKPOINT })];
        assert.strictEqual(c.judge(rows, archiveReward()), 'rejected');
        assert.strictEqual(c.judge(rows, archiveReward({ replayNodeClass: true })), 'verified');
    });

    // Mainnet arms both fold gates from 0, so a v1 archive head at DOGE 100 is past the term.
    it('screens a stale-stamped archive head past the fold term only above the gate', function () {
        const c = new AnchorProofClient({ COIN: 'BTC', NETWORK: 'mainnet' }, { url: 'http://x.invalid' });
        const rows = [head({ status: STALE_CHECKPOINT, checkpoint_network: 'mainnet' })];
        assert.strictEqual(c.judge(rows, archiveReward({ network: 'mainnet', replayNodeClass: true })), 'rejected');
        assert.strictEqual(judgeAnchors(rows, archiveReward({ network: 'mainnet', replayNodeClass: true })), 'verified',
            'the shared binding alone would verify it, so the rejection is the screen');
    });

    // An old peer writes no action_index, so the bundle header comes from the filtered maximum.
    it('takes an old-peer bundle header from a stale-stamped section only above the gate', function () {
        const row = section({ status: STALE_CHECKPOINT, checkpoint_network: 'mainnet' });
        delete row.action_index;
        assert.strictEqual(judgeAnchors([row], bundleReward({ network: 'mainnet', replayNodeClass: true })), 'verified');
        assert.strictEqual(judgeAnchors([row], bundleReward({ network: 'mainnet' })), 'rejected');
    });

    describe('activation row', function () {
        it('arms regtest from 0 and mainnet at the 1.0.2 boundary on every chain', function () {
            assert.strictEqual(gateRegistry.activeAt(GATE, 'regtest', 'BTC', 0, null), true);
            assert.strictEqual(gateRegistry.activeAt(GATE, 'mainnet', 'BTC', 981499, null), false);
            assert.strictEqual(gateRegistry.activeAt(GATE, 'mainnet', 'BTC', 981500, null), true);
            assert.strictEqual(gateRegistry.activeAt(GATE, 'mainnet', 'LTC', 3235500, null), true);
            assert.strictEqual(gateRegistry.activeAt(GATE, 'mainnet', 'DOGE', 6512499, null), false);
        });
    });
});
