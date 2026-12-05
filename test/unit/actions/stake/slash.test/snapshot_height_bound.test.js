// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const Slash = require('../../../../../src/actions/slash/index.js');
const {
    params, data, dexProof, useSlashHarness,
} = require('./helpers/slash_harness.js');

let indexer, ctx, handler, offender;
const bind = h => { ({ indexer, ctx, handler, offender } = h); };

describe('SLASH bounded snapshot height @regression @tier1', function () {
    useSlashHarness(bind);

    it('rejects an exponent-form unsafe snapshot before membership or settlement', async function () {
        const { msgA, msgB } = dexProof('1000000000000000000000',
            '1000000000000000000000');
        const d = data();
        await handler.parse(params('cross_chain', offender.pubHex, msgA,
            offender.privateKey, msgB, offender.privateKey), d, null);

        assert.strictEqual(d.STATUS,
            'invalid: snapshot_block (must be a past or current safe integer)');
        assert.ok(indexer.indexerDb.getValidatorsByCapability.notCalled);
        assert.ok(indexer.indexerDb.slashCapabilityStake.notCalled);
        assert.ok(indexer.indexerDb.createCapabilitySlashEvent.notCalled);
    });

    it('keeps the unsafe-height legacy verdict while the gate is unarmed', async function () {
        const testnetHandler = new Slash(Object.assign({}, ctx, {
            config: Object.assign({}, indexer.config, { NETWORK: 'testnet' }),
        }));
        const { msgA, msgB } = dexProof('1000000000000000000000',
            '1000000000000000000000');
        const d = data();

        await testnetHandler.parse(params('cross_chain', offender.pubHex, msgA,
            offender.privateKey, msgB, offender.privateKey), d, null);

        assert.strictEqual(d.STATUS, 'valid');
        assert.ok(indexer.indexerDb.getValidatorsByCapability.calledOnce);
    });
});
