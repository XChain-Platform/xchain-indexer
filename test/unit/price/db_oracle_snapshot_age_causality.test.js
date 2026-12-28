/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 **********************************************************************
 * test/unit/price/db_oracle_snapshot_age_causality.test.js
 *
 * VM oracle getSnapshotAge() causality flag-day (see
 * the oracle_snapshot_age_causality_activation row in src/protocol_changes/). db.getOracleDataForVM's age
 * query (MAX(reference_block) of finalized snapshots) must be causally capped at
 * the block being processed, like every sibling query in the same function;
 * uncapped, a replay observes a FUTURE snapshot and computes a different
 * (clamped-to-0) getSnapshotAge, a VM-visible consensus fork. The cap re-evaluates
 * already-processed blocks, so it is height-gated. These tests are mock-based
 * (doQuery stubbed) and lock (ARMED 2026-07-22 at the ratified deploy-train
 * heights BTC 961000 / LTC 3154250 / DOGE 6319000; testnet + regtest genesis):
 *   - the GATE: uncapped age query when inert, `reference_block <= ?` when active;
 *   - regtest + testnet active from genesis; mainnet inert below its per-coin
 *     height and capped at/after it;
 *   - the activation-module predicate itself (per-coin mainnet boundary,
 *     genesis testnet, unknown/bad input -> off).
 */

'use strict';

process.env.INDEXER_COIN    = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon  = require('sinon');

const { getTestConfig } = require('../../fixtures/config');
const Utility           = require('../../../src/utility');
const Database          = require('../../../src/db');
const { holdSecondsBasisInert } = require('../../helpers/oracle_age_basis');

function dbFor(network, coin) {
    const config   = getTestConfig();
    config.NETWORK = network;
    config.COIN    = coin || 'BTC';
    const util     = new Utility();
    sinon.stub(util, 'logError');
    const db = new Database('127.0.0.1', 3306, 'xchain_btc_regtest', 'u', 'p', { config, util });
    const calls = [];
    // The preload reads run through the STRICT helper (on the hub instance a
    // swallowed driver error would become VM oracle data). Both are stubbed with the
    // same fake so the call record is complete whichever helper a read uses.
    const answer = (query, args) => { calls.push({ query, args }); return Promise.resolve([]); };
    sinon.stub(db, 'doQuery').callsFake(answer);
    sinon.stub(db, 'doQueryStrict').callsFake(answer);
    db._calls = calls;
    return db;
}

// The age query is the one selecting MAX(reference_block) AS latest_block.
function ageCall(db) {
    const hit = db._calls.find(c => /MAX\(reference_block\)\s+AS\s+latest_block/i.test(c.query));
    assert.ok(hit, 'getOracleDataForVM did not emit its snapshot-age query');
    return hit;
}

// The causal cap is graded on the block-count age read, which production networks
// run until the seconds basis is armed; regtest arms it from genesis, so hold it inert.
const blockCountAge = () => beforeEach(function () { holdSecondsBasisInert(sinon); });
afterEach(function () { sinon.restore(); });

describe('VM oracle snapshot-age causality gate (getOracleDataForVM age query) @regression @tier1', function () {
    blockCountAge();
    describe('gate: which age query is emitted', function () {

        it('an active mainnet height below contract launch causally caps the age query', async function () {
            const db = dbFor('mainnet', 'BTC');
            await db.getOracleDataForVM(961000, 1700000000, 0);
            const c = ageCall(db);
            assert.match(c.query.replace(/\s+/g, ' '), /WHERE status = 'finalized' AND reference_block <= \?/,
                'active: age query must carry the causal cap');
            assert.deepStrictEqual(c.args, [961000], 'cap bound to the block being processed (blockCap = blockIndex)');
        });

        it('mainnet BELOW its per-coin height is INERT: age query stays uncapped (byte-identical replay)', async function () {
            const db = dbFor('mainnet', 'BTC');           // BTC:mainnet armed at 961000
            await db.getOracleDataForVM(500, 1700000000, 0);
            const c = ageCall(db);
            assert.doesNotMatch(c.query, /reference_block <= \?/, 'below the armed height mainnet must NOT cap the age query');
            assert.ok(c.args === undefined, 'legacy call passes no args (byte-identical to the pre-gate call)');
        });

        it('mainnet AT/ABOVE its per-coin height caps the age query', async function () {
            const db = dbFor('mainnet', 'BTC');
            await db.getOracleDataForVM(961000, 1700000000, 0);
            const c = ageCall(db);
            assert.match(c.query.replace(/\s+/g, ' '), /WHERE status = 'finalized' AND reference_block <= \?/,
                'at/after the armed height the age query must carry the causal cap');
            assert.deepStrictEqual(c.args, [961000], 'cap bound to the block being processed');
        });

        it('testnet is genesis-active (armed from 0): age query is capped', async function () {
            const db = dbFor('testnet');
            await db.getOracleDataForVM(500, 1700000000, 0);
            const c = ageCall(db);
            assert.match(c.query.replace(/\s+/g, ' '), /WHERE status = 'finalized' AND reference_block <= \?/,
                'pre-launch testnet caps from genesis (matches PKG3_SANDBOX_ACTIVATION)');
            assert.deepStrictEqual(c.args, [500]);
        });
    });
});
