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
const sinon = require('sinon');
const swq = require('../../../../../src/consensus/stake_weighted_quorum.js');
const {
    buried, genKey, params, data, dexProof, configProof, useSlashHarness,
} = require('./helpers/slash_harness.js');

let indexer, handler, offender;
const bind = h => { ({ indexer, handler, offender } = h); };

function sourceSet(ownKey, delegatedKey){
    return [
        { pubkey: ownKey, source: 'source-a', weight: '1005' },
        { pubkey: delegatedKey, source: 'source-a', weight: '1005' },
    ];
}

describe('SLASH stake set consistency @regression @tier1', function () {
    useSlashHarness(bind);

    it('uses the weighted set for sub-floor membership and source burn', async function () {
        const own = genKey();
        const validators = sourceSet(own.pubHex, offender.pubHex);
        indexer.config.STAKING = { CAPABILITIES: { cross_chain: { MIN_STAKE: '5000' } } };
        assert.strictEqual(swq.meetsStakeThreshold(validators, [own.pubHex]), true);
        assert.strictEqual(swq.meetsStakeThreshold(validators, [offender.pubHex]), true);

        indexer.indexerDb.getValidatorsByCapability = sinon.stub().resolves([]);
        indexer.indexerDb.getStakeWeightsByCapability = sinon.stub().resolves(validators);
        indexer.indexerDb.getAddressId = sinon.stub().callsFake(async address =>
            address === 'source-a' ? 42 : 1);
        indexer.indexerDb.slashCapabilityStake.resolves({
            total: '1005', releases: [{ address: 'source-a', amount: '1005' }],
        });

        const { msgA, msgB } = dexProof();
        const d = data();
        await handler.parse(params('cross_chain', offender.pubHex, msgA,
            offender.privateKey, msgB, offender.privateKey), d, null);

        assert.strictEqual(d.STATUS, 'valid');
        assert.ok(indexer.indexerDb.getStakeWeightsByCapability.calledOnce);
        assert.deepStrictEqual(indexer.indexerDb.getStakeWeightsByCapability.firstCall.args,
            ['cross_chain', buried(100), '5000']);
        assert.ok(indexer.indexerDb.getValidatorsByCapability.notCalled);
        assert.strictEqual(indexer.indexerDb.slashCapabilityStake.firstCall.args[4], 42);
        assert.strictEqual(indexer.indexerDb.createCapabilitySlashEvent.firstCall.args[0].AMOUNT, '1005');
    });

    it('uses the whole-federation weighted set for XCONFIG source burn', async function () {
        const own = genKey();
        const validators = sourceSet(own.pubHex, offender.pubHex);
        indexer.indexerDb.getActiveValidators = sinon.stub().resolves([]);
        indexer.indexerDb.getActiveStakeWeights = sinon.stub().resolves(validators);
        indexer.indexerDb.getAddressId = sinon.stub().callsFake(async address =>
            address === 'source-a' ? 42 : 1);
        indexer.indexerDb.slashCapabilityStake.resolves({
            total: '1005', releases: [{ address: 'source-a', amount: '1005' }],
        });

        const { msgA, msgB } = configProof();
        const d = data();
        await handler.parse(params('config', offender.pubHex, msgA,
            offender.privateKey, msgB, offender.privateKey), d, null);

        assert.strictEqual(d.STATUS, 'valid');
        assert.deepStrictEqual(indexer.indexerDb.getActiveStakeWeights.firstCall.args,
            [buried(150)]);
        assert.ok(indexer.indexerDb.getActiveValidators.notCalled);
        assert.strictEqual(indexer.indexerDb.slashCapabilityStake.firstCall.args[4], 42);
        assert.strictEqual(indexer.indexerDb.createCapabilitySlashEvent.firstCall.args[0].AMOUNT, '1005');
    });

    it('keeps the legacy count-set rejection while the gate is unarmed', async function () {
        handler.config.NETWORK = 'mainnet';
        indexer.indexerDb.getValidatorsByCapability = sinon.stub().resolves([]);
        const { msgA, msgB } = dexProof();
        const d = data();

        await handler.parse(params('cross_chain', offender.pubHex, msgA,
            offender.privateKey, msgB, offender.privateKey), d, null);

        assert.match(d.STATUS, /not in capability snapshot/);
        assert.ok(indexer.indexerDb.getStakeWeightsByCapability.notCalled);
        assert.ok(indexer.indexerDb.slashCapabilityStake.notCalled);
    });

    it('keeps legacy XCONFIG membership and key burn while the gate is unarmed', async function () {
        handler.config.NETWORK = 'mainnet';
        indexer.indexerDb.getActiveStakeWeights = sinon.stub().resolves([]);
        const { msgA, msgB } = configProof();
        const d = data();

        await handler.parse(params('config', offender.pubHex, msgA,
            offender.privateKey, msgB, offender.privateKey), d, null);

        assert.strictEqual(d.STATUS, 'valid');
        assert.deepStrictEqual(indexer.indexerDb.getActiveValidators.firstCall.args,
            [buried(150)]);
        assert.ok(indexer.indexerDb.getActiveStakeWeights.notCalled);
        assert.strictEqual(indexer.indexerDb.slashCapabilityStake.firstCall.args[4], null);
    });
});
