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
 * test/unit/cross_chain/settle_quorum_repeated_pairs.test.js
 *
 * The cross-settle and bridge-settle quorum loops verify a repeated identical
 * (pubkey, sig) pair once, and a garbage-then-valid pair still counts the signer.
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN    = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon  = require('sinon');

const ed25519 = require('../../../src/consensus/ed25519.js');
const swq     = require('../../../src/consensus/stake_weighted_quorum.js');
const { verifyCanonicalQuorum } = require('../../../src/actions/cross_settle/quorum.js');
const createQuorum = require('../../../src/consensus/bridge_settle/quorum.js');

const PUBKEY = 'c'.repeat(64);
const BAD    = '1'.repeat(128);
const GOOD   = '2'.repeat(128);

function snapshotDb(){
    const validators = [{ pubkey: PUBKEY, source: 'validator-1', weight: '1' }];
    return {
        getValidatorsByCapability:   async () => validators,
        getStakeWeightsByCapability: async () => validators
    };
}

const LOOPS = {
    'cross-settle': (column) => verifyCanonicalQuorum(snapshotDb(), 'canonical', column, 1, 'regtest'),
    'bridge-settle': (column) => createQuorum({ swq }).verifyQuorum('canonical', column, 1, 'regtest', snapshotDb())
};

afterEach(function () { sinon.restore(); });

describe('settle quorum repeated signature pairs @regression @tier1', function () {
    for(const [name, run] of Object.entries(LOOPS)){
        it(name + ' verifies a repeated identical pair once', async function () {
            const verify = sinon.stub(ed25519, 'verify').returns(false);
            const entry = { pubkey: PUBKEY, sig: BAD };
            const q = await run(JSON.stringify(Array.from({ length: 50 }, () => entry)));
            assert.strictEqual(q.met, false);
            assert.strictEqual(verify.callCount, 1);
        });

        it(name + ' still counts a signer after repeated garbage', async function () {
            const verify = sinon.stub(ed25519, 'verify').callsFake((canonical, sig) => sig === GOOD);
            const bad = { pubkey: PUBKEY, sig: BAD };
            const q = await run(JSON.stringify([bad, bad, bad, { pubkey: PUBKEY, sig: GOOD }]));
            assert.strictEqual(q.met, true);
            assert.strictEqual(verify.callCount, 2);
        });
    }
});
