'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md.

const assert = require('assert');
const crypto = require('crypto');
const Database = require('../../../src/db');
const consensusRules = require('../../../src/consensus_rules_digest.js');
const gateRegistry = require('../../../src/consensus/gate_registry.js');
const startup = require('../../../src/XChainIndexer/startup.js');
const { gateHeightMap } = require('../../../src/consensus/retroactive/gate_heights.js');
const { UNARMED, UNPINNED, REGTEST_ARMING } = require('../../../src/protocol_changes/shared_rows.js');

const KEY = 'execute_native_metered_gas_activation.EXECUTE_NATIVE_METERED_GAS_ACTIVATION';
const ENV = 'XC_EXECUTE_NATIVE_METERED_GAS_REGTEST_ACTIVATION';
const HEIGHTS = { BTC: 168980, LTC: 5176000, DOGE: 68218100 };
const ALLOCATION_HEIGHTS = { BTC: 168720, LTC: 5175540, DOGE: 68215100 };
const BLOCK_SECONDS = { BTC: 422, LTC: 234, DOGE: 37 };
const READ_TIPS = { BTC: 168218, LTC: 5174610, DOGE: 68209091 };

function priorRecord(coin, appliedTip) {
    const gateHeights = gateHeightMap(gateRegistry, 'testnet', coin);
    delete gateHeights[KEY];
    return { gateHeights, appliedTip, scope: 'registry' };
}

function fakeConnection(recorded) {
    const state = { markers: [], commits: 0, rollbacks: 0 };
    const batch = crypto.createHash('sha256')
        .update(consensusRules.canonical(recorded.gateHeights) + '\n' + String(recorded.appliedTip)).digest('hex');
    return {
        state,
        async query(sql, params) {
            if(sql.startsWith('SELECT data, witness_hash')) return [{
                data: JSON.stringify({ applied_tip: recorded.appliedTip,
                    count: Object.keys(recorded.gateHeights).length, scope: recorded.scope }),
                witness_hash: batch,
            }];
            if(sql.startsWith('SELECT data FROM events')) return Object.keys(recorded.gateHeights).sort().map(key => ({
                data: JSON.stringify([key, recorded.gateHeights[key]]),
            }));
            if(sql.startsWith('INSERT INTO events') && sql.includes("'CONSENSUS_GATE_BOOT'")) state.markers.push(params);
            if(sql === 'COMMIT') state.commits++;
            if(sql === 'ROLLBACK') state.rollbacks++;
            return [];
        },
        async release() {},
    };
}

function bootAt(coin, tip) {
    const conn = fakeConnection(priorRecord(coin, tip - 1));
    const indexerDb = {
        transactionConnection: null,
        createDatabase: async () => true,
        verifyDatabase: async () => true,
        verifyTables: async () => true,
        runMigrations: async () => ({ lockSkipped: false }),
        getBlockIndex: async () => tip,
        consensusHeightGateMap: () => gateHeightMap(gateRegistry, 'testnet', coin),
        getConnection: async () => conn,
        recordConsensusGateBoot: Database.prototype.recordConsensusGateBoot,
        warnOnOrphanIndexIds: async () => {},
        warnOnLegacyReorgCursor: async () => {},
    };
    const indexer = {
        config: { NETWORK: 'testnet', COIN: coin },
        indexerDbName: 'indexer',
        indexerDb,
        schemaReady: false,
        recordConsensusGateBoot: startup.recordConsensusGateBoot,
        checkDecoderReorgHalt: async () => {},
        resolveBtcChainId: async () => {},
        hubDbSync: { start: async () => {} },
        util: { throwError(message) { throw new Error(message); } },
    };
    return { conn, indexer, run: async () => startup.verifyIndexerDatabase.call(indexer) };
}

describe('protocol_changes/EXECUTE_NATIVE_METERED_GAS row @regression @tier1', function () {
    const before = process.env[ENV];
    after(function () {
        if(before === undefined) delete process.env[ENV];
        else process.env[ENV] = before;
    });

    it('arms each testnet chain at least 24 hours after allocation metering and accepts the first boot before activation', async function () {
        delete process.env[ENV];
        const row = gateRegistry.get(KEY);
        assert.deepStrictEqual(row, {
            mainnet: row.mainnet,
            'BTC:testnet': HEIGHTS.BTC,
            'LTC:testnet': HEIGHTS.LTC,
            'DOGE:testnet': HEIGHTS.DOGE,
            testnet: UNARMED,
            regtest: UNPINNED,
        });
        assert.strictEqual(gateRegistry.activeAt(KEY, 'mainnet', 'LTC', UNARMED - 1, null),
            UNARMED - 1 >= row.mainnet);
        for(const coin of Object.keys(HEIGHTS)) {
            const height = HEIGHTS[coin];
            assert.ok(height > READ_TIPS[coin], coin);
            const delaySeconds = (height - ALLOCATION_HEIGHTS[coin]) * BLOCK_SECONDS[coin];
            assert.ok(delaySeconds >= 24 * 60 * 60, coin + ' delay is under 24 hours');
            assert.deepStrictEqual(delaySeconds, {
                BTC: 109720,
                LTC: 107640,
                DOGE: 111000,
            }[coin], coin);
            assert.strictEqual(gateRegistry.activeAt(KEY, 'testnet', coin, height - 1, null), false, coin);
            assert.strictEqual(gateRegistry.activeAt(KEY, 'testnet', coin, height, null), true, coin);

            const early = bootAt(coin, READ_TIPS[coin]);
            await early.run();
            assert.strictEqual(early.indexer.schemaReady, true, coin);
            assert.strictEqual(early.conn.state.commits, 1, coin);
            assert.strictEqual(early.conn.state.rollbacks, 0, coin);

            const late = bootAt(coin, height);
            await assert.rejects(late.run(), (error) => {
                assert.match(error.message, /moved at or below applied tip/);
                assert.ok(error.message.includes(KEY), error.message);
                return true;
            });
            assert.strictEqual(late.indexer.schemaReady, false, coin);
            assert.strictEqual(late.conn.state.markers.length, 0, coin);
        }
    });

    it('arms regtest only from the named environment height', function () {
        assert.strictEqual(REGTEST_ARMING[KEY].env, ENV);
        delete process.env[ENV];
        assert.strictEqual(gateRegistry.activeAt(KEY, 'regtest', 'LTC', 999, null), false);
        process.env[ENV] = '12';
        assert.strictEqual(gateRegistry.activeAt(KEY, 'regtest', 'LTC', 11, null), false);
        assert.strictEqual(gateRegistry.activeAt(KEY, 'regtest', 'LTC', 12, null), true);
    });
});
