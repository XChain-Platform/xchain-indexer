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
const sinon = require('sinon');
const { createMockIndexer } = require('../../../fixtures/mocks.js');
const Attest = require('../../../../src/actions/attest/index.js');
const ed25519 = require('../../../../src/consensus/ed25519.js');
const abw = require('../../../../src/actions/attest/attest_batch_wire.js');
const { ATTEST_BATCH_COMPLETION_STAMP } = require('../../../../src/actions/attest/constants.js');

const PUBKEY = 'a'.repeat(64);
const SIG = '1'.repeat(128);

function handler(network){
    const indexer = createMockIndexer();
    indexer.config.COIN = 'DOGE';
    indexer.config.NETWORK = network;
    indexer.indexerDb.getValidatorsByCapability = sinon.stub().resolves([{ pubkey: PUBKEY }]);
    indexer.indexerDb.getStakeWeightsByCapability = sinon.stub().resolves([]);
    indexer.indexerDb.getActiveCapabilityCount = sinon.stub().resolves(1);
    indexer.indexerDb.hasCapability = sinon.stub().resolves(true);
    return new Attest({
        config: indexer.config,
        util: indexer.util,
        mapper: indexer.mapper,
        decoderDb: indexer.decoderDb,
        indexerDb: indexer.indexerDb
    });
}

const DUPLICATE_SIGS = [{ pubkey: PUBKEY, sig: SIG }, { pubkey: PUBKEY, sig: '2'.repeat(128) }];

function batch(sigs){
    return {
        network: 'regtest',
        window_start: 1,
        window_end: 2,
        row_count: 0,
        btc_block_height: 1,
        rows: [],
        sigs
    };
}

describe('ATTEST batch signature work bound @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('refuses duplicate pubkeys before verification when armed', async function () {
        const verify = sinon.stub(ed25519, 'verify').returns(false);
        const result = await handler('regtest').verifyBatchQuorum(batch([
            { pubkey: PUBKEY, sig: SIG },
            { pubkey: PUBKEY.toUpperCase(), sig: '2'.repeat(128) }
        ]), 1);

        assert.deepStrictEqual(result, { ok: false, error: 'invalid: duplicate batch signer' });
        assert.strictEqual(verify.callCount, 0);
    });

    it('refuses an oversized unique signature set before verification when armed', async function () {
        const verify = sinon.stub(ed25519, 'verify').returns(false);
        const sigs = Array.from({ length: 1001 }, (_, index) => ({
            pubkey: index.toString(16).padStart(64, '0'), sig: SIG
        }));
        const result = await handler('regtest').verifyBatchQuorum(batch(sigs), 1);

        assert.deepStrictEqual(result, { ok: false, error: 'invalid: signature count exceeds limit' });
        assert.strictEqual(verify.callCount, 0);
    });

    it('applies the bound on the head path at the processing block height', async function () {
        const verify = sinon.stub(ed25519, 'verify').returns(false);
        const h = handler('regtest');
        const head = { ok: true, totalChunks: 1, batchKey: 'b'.repeat(64), windowStart: 1,
            windowEnd: 2, rowCount: 0, btcBlockHeight: 1 };
        sinon.stub(h, 'batchHeadWire').resolves({ error: null, head, mine: [] });
        sinon.stub(abw, 'reassembleAttestBatch').returns({ ok: true, batch: batch(DUPLICATE_SIGS) });
        h.indexerDb.createAttestationBatchAction = sinon.stub().resolves();
        const data = { BLOCK_INDEX: 5, ACTION_INDEX: 9, COIN: 'DOGE' };

        await h.parseBatchHead([], data, null);

        assert.strictEqual(data.STATUS, 'invalid: duplicate batch signer');
        assert.strictEqual(verify.callCount, 0);
    });

    it('applies the bound on the continuation that completes a batch', async function () {
        const verify = sinon.stub(ed25519, 'verify').returns(false);
        const h = handler('regtest');
        sinon.stub(h, 'headFromRow').returns({ totalChunks: 2, batchKey: 'b'.repeat(64) });
        sinon.stub(h, 'continuationsOfHead').returns([]);
        sinon.stub(abw, 'attestChunkCoverage').returns([0, 1]);
        sinon.stub(abw, 'reassembleAttestBatch').returns({ ok: true, batch: batch(DUPLICATE_SIGS) });
        h.indexerDb.setAttestBatchStatus = sinon.stub().resolves();

        await h.absorbCompletedBatch({ action_index: 9 }, [], { chunkIndex: 1, chunkB64: '' },
            { ACTION_INDEX: 10, BLOCK_INDEX: 5 });

        sinon.assert.calledOnceWithExactly(h.indexerDb.setAttestBatchStatus, 9,
            'invalid: duplicate batch signer' + ATTEST_BATCH_COMPLETION_STAMP);
        assert.strictEqual(verify.callCount, 0);
    });

    it('collapses identical attempts without changing the pre-activation verdict', async function () {
        const verify = sinon.stub(ed25519, 'verify').returns(false);
        const entry = { pubkey: PUBKEY, sig: SIG };
        const result = await handler('testnet').verifyBatchQuorum(batch([entry, entry, entry]), 1);

        assert.strictEqual(result.ok, false);
        assert.strictEqual(verify.callCount, 1);
    });
});
