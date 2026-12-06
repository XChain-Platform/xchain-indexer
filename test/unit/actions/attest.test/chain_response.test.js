// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const { createBaseData } = require('../../../fixtures/mocks');
const { stubGate } = require('../../../helpers/gate_modules.js');
const ed25519 = require('../../../../src/consensus/ed25519.js');
const {
    PUBKEY_A, SIG_A, REQ_ID, b64, makeRequestRow, setUpAttestHandler
} = require('../../../helpers/attest_fixture.js');

const CHAIN_RESPONSE_KEY = 'attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_ACTIVATION';

function v7Data(overrides = {}){
    return createBaseData({ ACTION: 'ATTEST', FORMAT: 7, BLOCK_INDEX: 100,
        ACTION_INDEX: 70, ...overrides });
}

function v7Params(overrides = {}){
    const p = { requestId: REQ_ID, providerId: 'http_get', payload: b64('hello'),
        status: 'ok', meta: 'm', effectiveTime: '1800000000',
        admitBlocks: 'BTC:101', sigs: [{ pubkey: PUBKEY_A, sig: SIG_A }], ...overrides };
    const head = ['7', p.requestId, p.providerId, p.payload, p.status, p.meta,
        p.effectiveTime, p.admitBlocks, String(p.sigs.length)];
    for(const sig of p.sigs) head.push(sig.pubkey, sig.sig);
    return head;
}

describe('Attest (ATTEST) v7 chain response @regression @tier3', function(){
    let indexer, handler, executeStub, chainGate;

    beforeEach(function(){
        ({ indexer, handler, executeStub } = setUpAttestHandler());
        chainGate = stubGate(sinon, CHAIN_RESPONSE_KEY, true);
        sinon.stub(ed25519, 'verify').returns(true);
    });

    afterEach(() => sinon.restore());

    it('parses the stamped wire and binds through the legacy close path', async function(){
        indexer.indexerDb.getAttestationRequestById.resolves(
            makeRequestRow({ block_index: 90, redundancy: 1 }));
        const data = v7Data();
        await handler.parse(v7Params(), data, null);

        assert.strictEqual(data.STATUS, 'valid');
        assert.strictEqual(data.RESPONSE_PAYLOAD, 'hello');
        assert.strictEqual(data.RESPONSE_STATUS, 'ok');
        assert.strictEqual(data.VALID_SIGS, 1);
        assert.ok(indexer.indexerDb.updateAttestationRequestStatus
            .calledOnceWith(REQ_ID, 'fulfilled', 100));
        assert.ok(executeStub.parse.calledOnce, 'the existing callback path fires');
    });

    it('lets the first valid v7 win and records the later one as already fulfilled', async function(){
        const request = makeRequestRow({ block_index: 90, redundancy: 1 });
        indexer.indexerDb.getAttestationRequestById.callsFake(async () => request);
        indexer.indexerDb.updateAttestationRequestStatus.callsFake(async (_id, status) => {
            request.request_status = status;
        });

        const first = v7Data({ ACTION_INDEX: 70 });
        await handler.parse(v7Params({ payload: b64('first') }), first, null);
        const second = v7Data({ ACTION_INDEX: 71 });
        await handler.parse(v7Params({ payload: b64('second') }), second, null);

        assert.strictEqual(first.STATUS, 'valid');
        assert.strictEqual(second.STATUS, 'invalid: REQUEST already fulfilled');
        assert.strictEqual(executeStub.parse.callCount, 1);
        assert.strictEqual(indexer.indexerDb.createAttestationResponse.callCount, 2);
    });

    it('rejects a v7 after the request deadline without closing it', async function(){
        indexer.indexerDb.getAttestationRequestById.resolves(
            makeRequestRow({ block_index: 90, deadline_block: 99, redundancy: 1 }));
        const data = v7Data({ BLOCK_INDEX: 100 });
        await handler.parse(v7Params(), data, null);
        assert.strictEqual(data.STATUS, 'invalid: REQUEST expired (deadline_block=99)');
        assert.ok(indexer.indexerDb.updateAttestationRequestStatus.notCalled);
        assert.ok(executeStub.parse.notCalled);
    });

    it('keeps the existing expiry sweep result for an unanswered chain-era request', async function(){
        indexer.indexerDb.getAttestationRequestById.resolves(
            makeRequestRow({ block_index: 90, deadline_block: 99, redundancy: 1 }));
        const data = v7Data({ FORMAT: 2, IS_SYNTHETIC: true, BLOCK_INDEX: 100,
            REQUEST_ID: REQ_ID });
        await handler.parse(['2', REQ_ID], data, null);
        assert.strictEqual(data.STATUS, 'valid');
        assert.ok(indexer.indexerDb.updateAttestationRequestStatus
            .calledOnceWith(REQ_ID, 'expired', 100));
    });

    it('accepts only ok, a canonical admission map, and a body within 5120 bytes', async function(){
        indexer.indexerDb.getAttestationRequestById.resolves(
            makeRequestRow({ block_index: 90, redundancy: 1 }));
        const badStatus = v7Data({ ACTION_INDEX: 71 });
        await handler.parse(v7Params({ status: 'timeout' }), badStatus, null);
        assert.strictEqual(badStatus.STATUS, 'invalid: STATUS (ATTEST v7 requires ok)');

        const badMap = v7Data({ ACTION_INDEX: 72 });
        await handler.parse(v7Params({ admitBlocks: 'DOGE:2,BTC:1' }), badMap, null);
        assert.strictEqual(badMap.STATUS, 'invalid: ADMIT_BLOCKS (non-canonical)');

        const oversize = v7Data({ ACTION_INDEX: 73 });
        await handler.parse(v7Params({ payload: b64('x'.repeat(5121)) }), oversize, null);
        assert.strictEqual(oversize.STATUS,
            'invalid: RESPONSE_PAYLOAD exceeds 5120-byte chain cap');
    });

    it('takes the exact unknown-version no-write path below the gate', async function(){
        chainGate.returns(false);
        const v7 = v7Data();
        const unknown = v7Data({ FORMAT: 9 });
        await handler.parse(v7Params(), v7, null);
        await handler.parse(['9'], unknown, null);

        assert.strictEqual(v7.STATUS, unknown.STATUS);
        assert.ok(indexer.indexerDb.getAttestationRequestById.notCalled);
        assert.ok(indexer.indexerDb.createAttestationResponse.notCalled);
        assert.ok(indexer.mapper.createMappings.notCalled);
    });
});
