'use strict';

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const ProtocolChanges = require('../../../../src/protocol_changes.js');
const { gateHeightMap, classifyGateMoves } = require('../../../../src/consensus/retroactive/gate_heights.js');
const { bodyDigestActive } = require('../../../../src/actions/anchor/archive/body_digest.js');
const marketExpiration = require('../../../../src/db/market_expiration.js');

// Each reader's clock: the BTC-anchored rows pass coin BTC on every chain, the
// chain-local rows pass the indexer's own coin and block index.
const BTC_CLOCKED = [
    'dispatch_quorum.DISPATCH_SNAPSHOT_BURIAL_ACTIVATION',
    'archive_body_digest_activation.ARCHIVE_BODY_DIGEST_ACTIVATION',
    'bridge_revive_admission.BRIDGE_REVIVE_ADMISSION_ACTIVATION',
    'anchor_replay_status_node_class_activation.ANCHOR_REPLAY_STATUS_NODE_CLASS_ACTIVATION',
];
const CHAIN_CLOCKED = [
    'deploy_chunk_group_activation.DEPLOY_CHUNK_GROUP_ACTIVATION',
    'order_expiry_cap_activation.ORDER_EXPIRY_CAP_ACTIVATION',
];
const BOUNDARY = { BTC: 981500, LTC: 3235500, DOGE: 6512500 };
const TESTNET_BOUNDARY = { BTC: 166300, LTC: 5162100, DOGE: 68166900 };
// Mainnet tips read for the 1.0.2 cut; every boundary sits above them.
const TIPS = { BTC: 979251, LTC: 3225900, DOGE: 6488366 };

function active(key, coin, height, network = 'mainnet'){
    return ProtocolChanges.registry.activeAt(key, network, coin, height, null);
}

describe('1.0.2 mainnet boundary rows @regression @tier1', function () {
    for(const key of BTC_CLOCKED){
        it('holds ' + key.split('.')[1] + ' off below BTC 981500 and on at it', function () {
            assert.strictEqual(active(key, 'BTC', 0), false);
            assert.strictEqual(active(key, 'BTC', 981499), false);
            assert.strictEqual(active(key, 'BTC', 981500), true);
        });
    }

    for(const key of CHAIN_CLOCKED){
        for(const coin of Object.keys(BOUNDARY)){
            it('holds ' + key.split('.')[1] + ' off below the ' + coin + ' boundary and on at it', function () {
                assert.strictEqual(active(key, coin, 0), false);
                assert.strictEqual(active(key, coin, 981499), false);
                assert.strictEqual(active(key, coin, BOUNDARY[coin] - 1), false);
                assert.strictEqual(active(key, coin, BOUNDARY[coin]), true);
            });
        }
    }

    it('reads the archive digest and expiry cap through their own readers at the boundary', function () {
        assert.strictEqual(bodyDigestActive('mainnet', 981499), false);
        assert.strictEqual(bodyDigestActive('mainnet', 981500), true);
        for(const coin of Object.keys(BOUNDARY)){
            const config = { NETWORK: 'mainnet', COIN: coin };
            assert.strictEqual(marketExpiration.active(config, { BLOCK_INDEX: BOUNDARY[coin] - 1 }), false);
            assert.strictEqual(marketExpiration.active(config, { BLOCK_INDEX: BOUNDARY[coin] }), true);
        }
    });

    it('records a future boundary on every mainnet indexer, so an in-place upgrade moves no gate', function () {
        for(const coin of Object.keys(BOUNDARY)){
            const current = gateHeightMap(ProtocolChanges, 'mainnet', coin);
            const recorded = { ...current };
            for(const key of BTC_CLOCKED.concat(CHAIN_CLOCKED)){
                assert.strictEqual(current[key], BOUNDARY[coin], key + ' on ' + coin);
                delete recorded[key];
            }
            const moves = classifyGateMoves({ recorded, current, tip: TIPS[coin], blockTimes: [] });
            assert.deepStrictEqual(moves.refused.map(move => move.key), [], coin);
        }
    });

    it('leaves testnet unarmed and regtest at genesis', function () {
        for(const key of BTC_CLOCKED.concat(CHAIN_CLOCKED)){
            const row = ProtocolChanges.get(key);
            assert.strictEqual(row.testnet, ProtocolChanges.UNARMED, key);
            assert.strictEqual(row.regtest, 0, key);
            for(const coin of Object.keys(BOUNDARY))
                assert.strictEqual(ProtocolChanges.registry.activeAt(key, 'regtest', coin, 0, null), true, key);
        }
    });
});

describe('1.0.2 testnet boundary rows @regression @tier1', function () {
    for(const key of BTC_CLOCKED){
        it('holds ' + key.split('.')[1] + ' off below BTC testnet 166300 and on at it', function () {
            assert.strictEqual(active(key, 'BTC', 0, 'testnet'), false);
            assert.strictEqual(active(key, 'BTC', TESTNET_BOUNDARY.BTC - 1, 'testnet'), false);
            assert.strictEqual(active(key, 'BTC', TESTNET_BOUNDARY.BTC, 'testnet'), true);
        });
    }

    for(const key of CHAIN_CLOCKED){
        for(const coin of Object.keys(TESTNET_BOUNDARY)){
            it('holds ' + key.split('.')[1] + ' off below the ' + coin + ' testnet boundary and on at it', function () {
                assert.strictEqual(active(key, coin, 0, 'testnet'), false);
                assert.strictEqual(active(key, coin, TESTNET_BOUNDARY[coin] - 1, 'testnet'), false);
                assert.strictEqual(active(key, coin, TESTNET_BOUNDARY[coin], 'testnet'), true);
            });
        }
    }

    it('records the testnet boundary of every row on every testnet indexer', function () {
        for(const coin of Object.keys(TESTNET_BOUNDARY)){
            const current = gateHeightMap(ProtocolChanges, 'testnet', coin);
            for(const key of BTC_CLOCKED.concat(CHAIN_CLOCKED))
                assert.strictEqual(current[key], TESTNET_BOUNDARY[coin], key + ' on ' + coin);
        }
    });
});
