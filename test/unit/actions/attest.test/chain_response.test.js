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
const path = require('path');

const { createBaseData } = require('../../../fixtures/mocks');
const { stubGate } = require('../../../helpers/gate_modules.js');
const ed25519 = require('../../../../src/consensus/ed25519.js');
const {
    PUBKEY_A, SIG_A, REQ_ID, b64, makeRequestRow, setUpAttestHandler
} = require('../../../helpers/attest_fixture.js');
const { createAttestMockHub } = require('../../../helpers/attest_mock_hub.js');

const CHAIN_RESPONSE_KEY = 'attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_ACTIVATION';
const HUB_ROOT = process.env.XCHAIN_HUB_DIR
    || path.resolve(__dirname, '../../../../../xchain-hub');
const AttestationConsensus = require(path.join(HUB_ROOT, 'src/attestation/consensus.js'));
const AttestationPublisher = require(path.join(HUB_ROOT, 'src/attestation/publisher.js'));
const ValidatorIdentity = require(path.join(HUB_ROOT, 'src/validators/identity.js'));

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

    it('verifies the wire emitted by real hub consensus and publisher code', async function(){
        ed25519.verify.restore();
        const verify = sinon.spy(ed25519, 'verify');
        const identity = new ValidatorIdentity(ValidatorIdentity.generate().privkeyHex);
        const pubkey = identity.getPubkeyHex().toLowerCase();
        const hub = createAttestMockHub({ identity, network: 'regtest' });
        hub.resolveAdmitBlocks = async () => ({ BTC: 101 });
        const providers = {
            getDef: () => ({ max_response_bytes: 65536, consensus_strategy: 'byte_equality' }),
            getModule: () => ({ agree: (proposals) => proposals[0] })
        };
        const consensus = new AttestationConsensus(hub, providers);
        const finalized = [];
        consensus.on('request:finalized', (event) => finalized.push(event));
        await consensus.propose(REQ_ID, {
            request: { request_id: REQ_ID, provider_id: 'http_get', block_index: 90, redundancy: 1 },
            providerId: 'http_get',
            redundancy: 1,
            snapshot: {},
            responsible: [{ pubkey }],
            leaderPubkey: pubkey,
            role: 'leader',
            myProposal: { body: Buffer.from('hello', 'utf8'), meta: 'm' },
            pinnedConsensusStrategy: 'byte_equality'
        });
        await new Promise((resolve) => setImmediate(resolve));
        assert.strictEqual(finalized.length, 1, 'the real single-validator round finalized');

        const publisher = new AttestationPublisher(hub);
        const wire = publisher.finalizedWire(finalized[0], REQ_ID);
        assert.ok(wire.startsWith('ATTEST|7|' + REQ_ID + '|'));
        assert.notStrictEqual(wire.split('|')[6], '', 'chain-era effective time is present');

        indexer.indexerDb.getAttestationRequestById.resolves(
            makeRequestRow({ request_id: REQ_ID, block_index: 90, redundancy: 1 }));
        indexer.indexerDb.getValidatorsByCapability.resolves([{ pubkey }]);
        indexer.indexerDb.hasCapability.callsFake(async (candidate) => candidate === pubkey);
        const data = v7Data();
        await handler.parse(wire.split('|').slice(1), data, null);

        const signedCanonical = consensus.buildCanonical(
            REQ_ID, 'http_get', Buffer.from('hello', 'utf8'), 'ok', 'm', 90,
            finalized[0].effectiveTime, finalized[0].admitBlocks).toString('utf8');
        assert.strictEqual(verify.firstCall.args[0].toString('utf8'), signedCanonical,
            'the real indexer handler rebuilds the exact bytes consensus signed');
        assert.strictEqual(ed25519.verify(Buffer.from(signedCanonical, 'utf8'),
            finalized[0].signatures[0].sig, pubkey), true,
        'the emitted signature verifies independently against those bytes');
        assert.strictEqual(data.STATUS, 'valid');
        assert.strictEqual(data.VALID_SIGS, 1);
        assert.ok(verify.called, 'the real indexer Ed25519 verifier checked the hub signature');
        for(const [, pending] of consensus.pending) if(pending.timer) clearTimeout(pending.timer);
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
        indexer.indexerDb.getAttestationRequestById.resolves(
            makeRequestRow({ block_index: 90, redundancy: 1 }));
        const v7 = v7Data();
        const unknown = v7Data({ FORMAT: 9 });
        await handler.parse(v7Params(), v7, null);
        await handler.parse(['9'], unknown, null);

        assert.strictEqual(v7.STATUS, unknown.STATUS);
        assert.ok(indexer.indexerDb.getAttestationRequestById.calledOnceWith(REQ_ID));
        assert.ok(indexer.indexerDb.createAttestationResponse.notCalled);
        assert.ok(indexer.mapper.createMappings.notCalled);
    });

    it('uses the real gate map at the request block when the landing block straddles activation', async function(){
        chainGate.restore();
        handler.config.NETWORK = 'testnet';
        handler.config.COIN = 'BTC';
        indexer.indexerDb.getAttestationRequestById.resolves(
            makeRequestRow({ block_index: 166299, redundancy: 1 }));

        const v7 = v7Data({ BLOCK_INDEX: 166300 });
        const unknown = v7Data({ FORMAT: 9, BLOCK_INDEX: 166300 });
        await handler.parse(v7Params(), v7, null);
        await handler.parse(['9'], unknown, null);

        assert.strictEqual(v7.STATUS, unknown.STATUS);
        assert.ok(indexer.indexerDb.createAttestationResponse.notCalled);
        assert.ok(indexer.mapper.createMappings.notCalled);
    });
});
