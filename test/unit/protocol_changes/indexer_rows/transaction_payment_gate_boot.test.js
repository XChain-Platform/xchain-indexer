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
const crypto = require('crypto');
const ProtocolChanges = require('../../../../src/protocol_changes.js');
const Database = require('../../../../src/db');
const consensusRules = require('../../../../src/consensus_rules_digest.js');
const startup = require('../../../../src/XChainIndexer/startup.js');
const { gateHeightMap } = require('../../../../src/consensus/retroactive/gate_heights.js');

const KEY = 'transaction_payment_activation.TRANSACTION_PAYMENT_ACTIVATION';
// Public testnet tips read on 2026-12-09 (mempool.space testnet4 for BTC, sochain network_info
// for LTC and DOGE). BTC is already past its 1.0.0 height 165450; LTC and DOGE are still below
// their 1.0.0 heights 5155700 and 68153400, so the payment heights must only clear these tips.
const READ_TIPS = { BTC: 165660, LTC: 5128123, DOGE: 68152044 };
const MAINNET = { BTC: 981500, LTC: 3235500, DOGE: 6512500 };
const COINS = Object.keys(READ_TIPS);

function testnetHeight(coin){
    return ProtocolChanges.get(KEY)[coin + ':testnet'];
}

function active(network, coin, height){
    return ProtocolChanges.registry.activeAt(KEY, network, coin, height, null);
}

// The recorded map of an indexer that last booted before this gate existed.
function priorRecord(network, coin, appliedTip){
    const gateHeights = gateHeightMap(ProtocolChanges, network, coin);
    delete gateHeights[KEY];
    return { gateHeights, appliedTip, scope: 'registry' };
}

function fakeConnection(recorded){
    const state = { markers: [], commits: 0, rollbacks: 0 };
    const batch = crypto.createHash('sha256')
        .update(consensusRules.canonical(recorded.gateHeights) + '\n' + String(recorded.appliedTip)).digest('hex');
    return {
        state,
        async query(sql, params){
            if(sql.startsWith('SELECT data, witness_hash'))
                return [{
                    data: JSON.stringify({ applied_tip: recorded.appliedTip,
                        count: Object.keys(recorded.gateHeights).length, scope: recorded.scope }),
                    witness_hash: batch
                }];
            if(sql.startsWith('SELECT data FROM events'))
                return Object.keys(recorded.gateHeights).sort().map(key => ({
                    data: JSON.stringify([key, recorded.gateHeights[key]])
                }));
            if(sql.startsWith('INSERT INTO events') && sql.includes("'CONSENSUS_GATE_BOOT'")) state.markers.push(params);
            if(sql === 'COMMIT') state.commits++;
            if(sql === 'ROLLBACK') state.rollbacks++;
            return [];
        },
        async release(){}
    };
}

// Boot the indexer on the live registry's own map for this chain at this tip.
function bootAt(network, coin, tip){
    const conn = fakeConnection(priorRecord(network, coin, tip - 1));
    const current = gateHeightMap(ProtocolChanges, network, coin);
    const indexerDb = {
        transactionConnection: null,
        createDatabase: async () => true,
        verifyDatabase: async () => true,
        verifyTables: async () => true,
        runMigrations: async () => ({ lockSkipped: false }),
        getBlockIndex: async () => tip,
        consensusHeightGateMap: () => current,
        getConnection: async () => conn,
        recordConsensusGateBoot: Database.prototype.recordConsensusGateBoot,
        warnOnOrphanIndexIds: async () => {},
        warnOnLegacyReorgCursor: async () => {}
    };
    const indexer = {
        config: { NETWORK: network, COIN: coin },
        indexerDbName: 'indexer',
        indexerDb,
        schemaReady: false,
        recordConsensusGateBoot: startup.recordConsensusGateBoot,
        checkDecoderReorgHalt: async () => {},
        resolveBtcChainId: async () => {},
        hubDbSync: { start: async () => {} },
        util: { throwError(message){ throw new Error(message); } }
    };
    return { conn, indexer, run: async () => startup.verifyIndexerDatabase.call(indexer) };
}

// The testnet rows of one chain, then the mainnet refusal for the same chain.
function defineChainRows(coin){
    it('arms ' + coin + ' testnet at a height above the tip read on 2026-12-09', function () {
        assert.ok(Number.isSafeInteger(testnetHeight(coin)), coin);
        assert.ok(testnetHeight(coin) > READ_TIPS[coin], coin);
    });

    it('holds the payment context off below the ' + coin + ' testnet height and on from it', function () {
        const height = testnetHeight(coin);
        assert.strictEqual(active('testnet', coin, 0), false);
        assert.strictEqual(active('testnet', coin, READ_TIPS[coin]), false);
        assert.strictEqual(active('testnet', coin, height - 1), false);
        assert.strictEqual(active('testnet', coin, height), true);
        assert.strictEqual(active('testnet', coin, height + 1), true);
    });

    it('lets a ' + coin + ' testnet indexer boot 1.0.2 over a record that lacks the gate', async function () {
        const boot = bootAt('testnet', coin, testnetHeight(coin) - 1);
        await boot.run();
        assert.strictEqual(boot.indexer.schemaReady, true);
        assert.strictEqual(boot.conn.state.commits, 1);
        assert.strictEqual(boot.conn.state.rollbacks, 0);
    });

    it('refuses a ' + coin + ' testnet indexer already at or past the testnet height', async function () {
        const boot = bootAt('testnet', coin, testnetHeight(coin));
        await assert.rejects(boot.run(), (error) => {
            assert.match(error.message, /moved at or below applied tip/);
            assert.ok(error.message.includes(KEY), error.message);
            return true;
        });
        assert.strictEqual(boot.indexer.schemaReady, false);
        assert.strictEqual(boot.conn.state.markers.length, 0);
    });

    it('keeps the ' + coin + ' mainnet boundary and refuses a first 1.0.2 boot past it', async function () {
        assert.strictEqual(ProtocolChanges.get(KEY)[coin + ':mainnet'], MAINNET[coin]);
        assert.strictEqual(active('mainnet', coin, MAINNET[coin] - 1), false);
        assert.strictEqual(active('mainnet', coin, MAINNET[coin]), true);

        const early = bootAt('mainnet', coin, MAINNET[coin] - 1);
        await early.run();
        assert.strictEqual(early.indexer.schemaReady, true);

        for(const tip of [MAINNET[coin], MAINNET[coin] + 100]){
            const late = bootAt('mainnet', coin, tip);
            await assert.rejects(late.run(), (error) => {
                assert.match(error.message, /moved at or below applied tip/);
                assert.ok(error.message.includes(KEY), error.message);
                return true;
            });
            assert.strictEqual(late.indexer.schemaReady, false);
            assert.strictEqual(late.conn.state.markers.length, 0);
        }
    });
}

describe('1.0.2 transaction payment gate testnet heights @regression @tier1', function () {
    for(const coin of COINS) defineChainRows(coin);

    it('keeps the mainnet row and regtest, and turns the bare testnet entry from 0 to UNARMED', function () {
        const row = ProtocolChanges.get(KEY);
        assert.strictEqual(row.mainnet, MAINNET.BTC);
        assert.strictEqual(row.testnet, ProtocolChanges.UNARMED);
        assert.strictEqual(row.regtest, 0);
        for(const coin of COINS) assert.strictEqual(active('regtest', coin, 0), true, coin);
    });
});
