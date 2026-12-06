/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 **********************************************************************/

'use strict';

const assert = require('assert');
const sinon = require('sinon');
const derive = require('../../../../src/consensus/anchor_reward_derive.js');
const AnchorProofClient = require('../../../../src/consensus/doge_peer_clients/anchor_proof_client.js');
const { stubActiveAt } = require('../../../helpers/gate_modules.js');
const registry = require('../../../../src/consensus/gate_registry.js');

function terminatedAt(network, coin, height) {
    return Boolean(registry.activeAt(TERM_GATE, network, coin, height, null)
        && registry.activeAt(FOLD_GATE, network, coin, height, null));
}

const PUBLISHER = 'aa'.repeat(32);
const FOLD_ENV = 'XC_ANCHOR_FOLD_REGTEST_ACTIVATION';
const FOLD_GATE = 'anchor_fold_activation.ANCHOR_FOLD_ACTIVATION';
const TERM_GATE = 'anchor_archive_fold_term_activation.ANCHOR_ARCHIVE_FOLD_TERM_ACTIVATION';

// Run fn with the fold gate active and the archive fold-term gate off, the one gate
// state where a rule keyed on the fold gate alone would refuse an eligible archive reward.
function withFoldOnly(fn) {
    stubActiveAt(sinon, TERM_GATE, false);
    try {
        return withFoldHeight(0, fn);
    } finally {
        sinon.restore();
    }
}

function withFoldHeight(height, fn) {
    const before = process.env[FOLD_ENV];
    process.env[FOLD_ENV] = String(height);
    try {
        return fn();
    } finally {
        if (before === undefined) delete process.env[FOLD_ENV];
        else process.env[FOLD_ENV] = before;
    }
}

function rewardRow(overrides = {}) {
    return Object.assign({
        reward_type: 'anchor_archive',
        network: 'regtest',
        snapshot_block: 0,
    }, overrides);
}

function archiveAnchor(overrides = {}) {
    return Object.assign({
        status: 'valid',
        version: 1,
        checkpoint_network: 'regtest',
        publisher: PUBLISHER,
        snapshot_block: 12,
        match_batch_seq: 7,
        block_index_doge: 0,
        confirmations: 60,
    }, overrides);
}

function archiveReward(overrides = {}) {
    return Object.assign({
        rewardType: 'anchor_archive',
        network: 'regtest',
        publisher: PUBLISHER,
        snapshotBlock: 12,
        roundReference: 7,
        minConfirmations: 60,
    }, overrides);
}

function proofClient() {
    return new AnchorProofClient(
        { COIN: 'BTC', NETWORK: 'regtest' },
        { url: 'http://doge.invalid/' });
}

describe('anchor archive fold-term gate', function () {
    describe('BTC reward derivation', function () {
        it('refuses an archive reward at the regtest term height', function () {
            withFoldHeight(0, function () {
                assert.strictEqual(derive.rowGatesActive(rewardRow()), false);
            });
        });

        it('keeps a pre-fold archive reward eligible when only the term is active', function () {
            withFoldHeight(1, function () {
                assert.strictEqual(derive.rowGatesActive(rewardRow()), true);
            });
        });

        it('keeps an archive reward eligible where the term is unarmed', function () {
            assert.strictEqual(derive.rowGatesActive(rewardRow({
                network: 'mainnet', snapshot_block: 1000000,
            })), !terminatedAt('mainnet', 'BTC', 1000000));
            assert.strictEqual(terminatedAt('testnet', 'BTC', 1), false);
            assert.strictEqual(derive.rowGatesActive(rewardRow({
                network: 'testnet', snapshot_block: 1,
            })), true);
            withFoldOnly(function () {
                assert.strictEqual(derive.rowGatesActive(rewardRow()), true);
            });
        });

        it('does not terminate the bundle family', function () {
            assert.strictEqual(derive.rowGatesActive(rewardRow({
                reward_type: 'anchor_bundle',
            })), true);
        });
    });

    describe('DOGE proof binding', function () {
        it('refuses an archive anchor at the regtest term height', function () {
            withFoldHeight(0, function () {
                assert.strictEqual(proofClient().judge([archiveAnchor()], archiveReward()), 'rejected');
            });
        });

        it('keeps a pre-fold archive anchor eligible when only the term is active', function () {
            withFoldHeight(1, function () {
                assert.strictEqual(proofClient().judge([archiveAnchor()], archiveReward()), 'verified');
            });
        });

        it('keeps archive proof valid where the term is unarmed', function () {
            assert.strictEqual(proofClient().judge([
                archiveAnchor({ checkpoint_network: 'mainnet' }),
            ], archiveReward({ network: 'mainnet' })),
            terminatedAt('mainnet', 'DOGE', 0) ? 'rejected' : 'verified');
            assert.strictEqual(terminatedAt('testnet', 'DOGE', 0), false);
            assert.strictEqual(proofClient().judge([
                archiveAnchor({ checkpoint_network: 'testnet' }),
            ], archiveReward({ network: 'testnet' })), 'verified');
            withFoldOnly(function () {
                assert.strictEqual(proofClient().judge([archiveAnchor()], archiveReward()), 'verified');
            });
        });

        it('does not terminate the bundle family', function () {
            const anchor = archiveAnchor({
                version: 0,
                action_index: 4,
                checkpoint_chain: 'BTC',
                snapshot_block: 12,
                match_batch_seq: null,
            });
            const reward = archiveReward({
                rewardType: 'anchor_bundle',
                roundReference: 12,
            });
            assert.strictEqual(proofClient().judge([anchor], reward), 'verified');
        });
    });
});
