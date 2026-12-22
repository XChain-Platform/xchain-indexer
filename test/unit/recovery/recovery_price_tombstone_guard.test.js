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

// Recovery applies a price tombstone only to a key whose latest carrier in the run sits at a
// strictly lower batch seq. The table may already hold mirror-fed rows, so a tombstone no
// earlier archive backs, or one that rides beside a write of the same key at its own seq,
// must leave the row in place.

const assert = require('assert');

const AnchorRecovery = require('../../../bin/recovery.js');
const ed25519 = require('../../../src/consensus/ed25519.js');
const { makeKeypair, signHex, buildBatch, rawMatch, rawPrice } = require('../../fixtures/anchor-archive.js');
const { util, memDb } = require('../../helpers/recovery_stubs.js');

let oracleKeys, crossKeys;

function batch(seq, actionIndex, opts){
    let built = buildBatch(seq, [rawMatch('m' + actionIndex)], oracleKeys, crossKeys, opts || {});
    built.v1.action_index = actionIndex;
    return built;
}

function dbOf(batches, mirrorRows){
    let db = memDb(batches.map(b => b.v1), [].concat(...batches.map(b => b.v2s)));
    for(let row of (mirrorRows || [])) db.prices.push(Object.assign({ id: db.prices.length + 1 }, row));
    return db;
}

async function recover(db, opts){
    let logs = [];
    let report = await new AnchorRecovery(db, Object.assign({ log: line => logs.push(line), util }, opts || {})).run();
    return { report, logs };
}

function keys(db){
    return db.prices.map(row => row.round_number + '/' + row.coin_pair).sort();
}

function mirrorRow(round, pair, price){
    return { round_number: round, coin_pair: pair, price: price || '55.5', status: 'finalized' };
}

function partialBatchRow(round){
    let price = rawPrice(round, 'BTC/USD');
    let rounds = [round, round + 1].map(r => ({ round: r, timestamp: price.block_timestamp,
        btcBlockHeight: price.reference_block, pairs: [{ coinPair: 'BTC/USD', price: price.price }],
        admitBlocks: null }));
    let canonical = ed25519.buildPriceBatchPayload(round, round + 1, 120, rounds, 'regtest');
    price.consensus_proof = JSON.stringify({
        batch: { first_round: round, last_round: round + 1, btc_block_height: 120 },
        sigs: oracleKeys.slice(0, 3).map(key => ({ pubkey: key.pubkey, sig: signHex(key, canonical) }))
    });
    return price;
}

function registerHostileTests(){
    it('keeps a mirror-fed row when no earlier batch carried the tombstoned key', async function(){
        let db = dbOf([
            batch(0, 100, { prices: [rawPrice(205, 'XCP/USD')] }),
            batch(1, 101, { tombstones: [{ round_number: 900, coin_pair: 'BTC/USD' }] })
        ], [mirrorRow(900, 'BTC/USD')]);
        let { report, logs } = await recover(db);

        assert.strictEqual(report.verified, 2);
        assert.deepStrictEqual(keys(db), ['205/XCP/USD', '900/BTC/USD']);
        assert.strictEqual(report.tombstones, 0);
        assert.strictEqual(report.tombstones_skipped, 1);
        assert.ok(logs.some(line => line.includes('batch 1 kept 1 price tombstone') &&
            line.includes('900/BTC/USD (no earlier batch carried it)')));
    });

    it('keeps the row an earlier head at the same seq wrote when a second head tombstones it', async function(){
        let db = dbOf([
            batch(0, 100, { prices: [rawPrice(205, 'XCP/USD')] }),
            batch(1, 101, { prices: [rawPrice(205, 'XCP/USD', { price: '101.75' })] }),
            batch(1, 102, { tombstones: [{ round_number: 205, coin_pair: 'XCP/USD' }] })
        ]);
        let { report, logs } = await recover(db);

        assert.strictEqual(report.verified, 3);
        assert.deepStrictEqual(db.prices.map(row => [row.round_number, row.price]), [[205, '101.75']]);
        assert.strictEqual(report.tombstones_skipped, 1);
        assert.ok(logs.some(line => line.includes('205/XCP/USD (carried at the same seq)')));
    });

    it('keeps a row its own archive writes beside a tombstone for the same key', async function(){
        let db = dbOf([
            batch(0, 100, { prices: [rawPrice(205, 'XCP/USD')] }),
            batch(1, 101, { prices: [rawPrice(205, 'XCP/USD', { price: '101.75' })],
                tombstones: [{ round_number: 205, coin_pair: 'XCP/USD' }] })
        ]);
        let { report } = await recover(db);

        assert.strictEqual(report.verified, 2);
        assert.deepStrictEqual(db.prices.map(row => [row.round_number, row.price]), [[205, '101.75']]);
        assert.strictEqual(report.tombstones_skipped, 1);
    });
}

function registerHonestTests(){
    it('applies a tombstone to a populated table when an earlier batch carried the key', async function(){
        let db = dbOf([
            batch(0, 100, { prices: [rawPrice(205, 'XCP/USD')] }),
            batch(1, 101, { tombstones: [{ round_number: 205, coin_pair: 'XCP/USD' }] })
        ], [mirrorRow(900, 'BTC/USD')]);
        let { report } = await recover(db);

        assert.strictEqual(report.verified, 2);
        assert.deepStrictEqual(keys(db), ['900/BTC/USD']);
        assert.strictEqual(report.tombstones, 1);
        assert.strictEqual(report.tombstones_skipped || 0, 0);
    });

    it('applies a tombstone whose carrier row recovery quarantined', async function(){
        let db = dbOf([
            batch(0, 100, { prices: [partialBatchRow(301)] }),
            batch(1, 101, { tombstones: [{ round_number: 301, coin_pair: 'BTC/USD' }] })
        ], [mirrorRow(301, 'BTC/USD')]);
        let { report } = await recover(db);

        assert.strictEqual(report.verified, 2);
        assert.deepStrictEqual(keys(db), []);
        assert.strictEqual(report.tombstones, 1);
    });

    it('applies each tombstone of a key archived, retracted, republished and retracted again', async function(){
        let tomb = { tombstones: [{ round_number: 205, coin_pair: 'XCP/USD' }] };
        let db = dbOf([
            batch(0, 100, { prices: [rawPrice(205, 'XCP/USD')] }),
            batch(1, 101, tomb),
            batch(2, 102, { prices: [rawPrice(205, 'XCP/USD', { price: '101.75' })] }),
            batch(3, 103, tomb)
        ]);
        let { report } = await recover(db);

        assert.strictEqual(report.verified, 4);
        assert.deepStrictEqual(keys(db), []);
        assert.strictEqual(report.tombstones, 2);
    });

    it('counts an applicable tombstone in a dry run and writes nothing', async function(){
        let db = dbOf([
            batch(0, 100, { prices: [rawPrice(205, 'XCP/USD')] }),
            batch(1, 101, { tombstones: [{ round_number: 205, coin_pair: 'XCP/USD' }] })
        ], [mirrorRow(205, 'XCP/USD')]);
        let { report } = await recover(db, { dryRun: true });

        assert.strictEqual(report.tombstones, 1);
        assert.strictEqual(report.tombstones_skipped || 0, 0);
        assert.deepStrictEqual(keys(db), ['205/XCP/USD']);
    });
}

function registerFailedCarrierTest(){
    it('keeps a tombstoned row whose only carrier failed verification and names the failure', async function(){
        let db = dbOf([
            batch(0, 100, { prices: [rawPrice(205, 'XCP/USD')], priceSignKeys: crossKeys }),
            batch(1, 101, { tombstones: [{ round_number: 205, coin_pair: 'XCP/USD' }] })
        ], [mirrorRow(205, 'XCP/USD')]);
        let { report, logs } = await recover(db);

        assert.strictEqual(report.verified, 1);
        assert.strictEqual(report.failed[0].batch_seq, 0);
        assert.deepStrictEqual(keys(db), ['205/XCP/USD']);
        assert.ok(logs.some(line => line.includes('205/XCP/USD (no carrier verified; an earlier batch failed)')));
    });
}

describe('AnchorRecovery price tombstone carrier guard @regression @tier1', function(){
    require('../../helpers/indexer_env.js').useIndexerEnv('DOGE', 'regtest');
    beforeEach(function(){
        oracleKeys = [makeKeypair(), makeKeypair(), makeKeypair(), makeKeypair()];
        crossKeys = [makeKeypair(), makeKeypair(), makeKeypair(), makeKeypair()];
    });
    registerHostileTests();
    registerHonestTests();
    registerFailedCarrierTest();
});
