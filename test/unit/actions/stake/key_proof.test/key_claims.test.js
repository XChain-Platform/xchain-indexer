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
const sinon = require('sinon');

const ed25519 = require('../../../../../src/consensus/ed25519.js');
const ProtocolChanges = require('../../../../../src/protocol_changes.js');
const {
    KEY_PROOF_GATE, buildKeyProofMessage, validateKeyProof,
} = require('../../../../../src/consensus/key_proof/index.js');
const { stubActiveAt } = require('../../../../helpers/gate_modules.js');
const {
    SOURCE, makeData, useStakeHarness,
} = require('../stake.test/helpers/stake_harness.js');
const {
    delegateData, useDelegateHarness,
} = require('../delegate.test/helpers/delegate_harness.js');

const PKCS8_SEED_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const VECTOR_SOURCE = 'bcrt1qtestsource0000000000000000000000000';
const VECTOR_SIGNATURE = '2ba151b683ee137e1cc6add5ee8f621862fb7eafa5fc5f74226c3c244093e1dfc' +
    '25991f6dc666d8c7093dd452c176236f2e5fb59717e9df3d0cd9a9be94b7d08';

function privateKey(seedByte) {
    const der = Buffer.concat([PKCS8_SEED_PREFIX, Buffer.alloc(32, seedByte)]);
    return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

function rawPublicKey(key) {
    return crypto.createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
}

function sign(key, message) {
    return crypto.sign(null, Buffer.from(message, 'utf8'), key).toString('hex');
}

const CLAIM_KEY = privateKey(1);
const OTHER_KEY = privateKey(2);
const CLAIM_PUBKEY = rawPublicKey(CLAIM_KEY);

describe('key proof canonical vector @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('registers an unarmed production gate that is active from regtest genesis', function () {
        const row = ProtocolChanges.get(KEY_PROOF_GATE);
        assert.deepStrictEqual(row, {
            mainnet: 0,
            'BTC:testnet': 165450,
            'LTC:testnet': 5155700,
            'DOGE:testnet': 68153400,
            testnet: 165450,
            regtest: 0,
        });
        assert.strictEqual(ProtocolChanges.registry.unitOf(KEY_PROOF_GATE), 'height');
    });

    it('matches the fixed seed signature and verifies with the production Ed25519 helper', function () {
        const message = buildKeyProofMessage('regtest', 'BTC', VECTOR_SOURCE, 'STAKE', 1);
        const signature = sign(CLAIM_KEY, message);
        assert.strictEqual(message,
            'XCHAIN-KEY-PROOF|1|regtest|BTC|' + VECTOR_SOURCE + '|STAKE|1');
        assert.strictEqual(signature, VECTOR_SIGNATURE);
        assert.strictEqual(ed25519.verify(message, signature, CLAIM_PUBKEY), true);
    });

    it('classifies empty proof as required and malformed proof as a bad signature', function () {
        stubActiveAt(sinon, KEY_PROOF_GATE, true);
        const data = { COIN: 'BTC', SOURCE, BLOCK_INDEX: 10, SIGNING_PUBKEY: CLAIM_PUBKEY };
        const config = { NETWORK: 'regtest' };
        assert.strictEqual(validateKeyProof(config, data, 'STAKE', 1, '', null),
            'invalid: KEY_PROOF (required)');
        assert.strictEqual(validateKeyProof(config, data, 'STAKE', 1, 'A'.repeat(128), null),
            'invalid: KEY_PROOF (bad signature)');
    });
});

const STAKE_CASES = [
    { label: 'STAKE v1', version: 1, contract: false },
    { label: 'STAKE v3', version: 3, contract: true },
];

function prepareStake(indexer, testCase) {
    if(!testCase.contract) return;
    indexer.indexerDb.getContract.resolves({ status_id: 1, cooldown_blocks: 10 });
    indexer.indexerDb.getStatusString.resolves('valid');
    indexer.indexerDb.getContractStakeOwner.resolves(null);
}

function stakeParams(testCase, proof) {
    const params = testCase.contract
        ? ['3', '10.00000000', CLAIM_PUBKEY, '5', 'XCHAIN']
        : ['1', '10.00000000', CLAIM_PUBKEY];
    if(proof !== undefined) params.push(proof);
    return params;
}

function stakeMessage(testCase, source) {
    return buildKeyProofMessage('regtest', 'BTC', source, 'STAKE', testCase.version,
        testCase.contract ? '5' : undefined, testCase.contract ? 'XCHAIN' : undefined);
}

describe('STAKE key proof claims @regression @tier2', function () {
    let indexer, handler;
    useStakeHarness((h) => { ({ indexer, handler } = h); });

    for(const testCase of STAKE_CASES) {
        it(testCase.label + ' keeps missing and extra trailing fields verdict-identical below the gate', async function () {
            prepareStake(indexer, testCase);
            const withoutProof = makeData({ FORMAT: testCase.version });
            const withExtra = makeData({ FORMAT: testCase.version });
            await handler.parse(stakeParams(testCase), withoutProof, null);
            await handler.parse(stakeParams(testCase, 'ignored-by-legacy-parser'), withExtra, null);
            assert.strictEqual(withoutProof.STATUS, 'valid');
            assert.deepStrictEqual(withExtra, withoutProof);
            assert.strictEqual(Object.hasOwn(withExtra, 'KEY_PROOF'), false);
        });

        it(testCase.label + ' requires KEY_PROOF before key ownership reads after activation', async function () {
            prepareStake(indexer, testCase);
            stubActiveAt(sinon, KEY_PROOF_GATE, true);
            const data = makeData({ FORMAT: testCase.version });
            await handler.parse(stakeParams(testCase), data, null);
            assert.strictEqual(data.STATUS, 'invalid: KEY_PROOF (required)');
            const keyRead = testCase.contract
                ? indexer.indexerDb.getContractStakeOwner
                : indexer.indexerDb.getActiveStakeByPubkey;
            assert.strictEqual(keyRead.called, false);
        });

        it(testCase.label + ' rejects a signature made by another key after activation', async function () {
            prepareStake(indexer, testCase);
            stubActiveAt(sinon, KEY_PROOF_GATE, true);
            const data = makeData({ FORMAT: testCase.version });
            const badProof = sign(OTHER_KEY, stakeMessage(testCase, SOURCE));
            await handler.parse(stakeParams(testCase, badProof), data, null);
            assert.strictEqual(data.STATUS, 'invalid: KEY_PROOF (bad signature)');
        });

        it(testCase.label + ' accepts the claimed key signature after activation', async function () {
            prepareStake(indexer, testCase);
            stubActiveAt(sinon, KEY_PROOF_GATE, true);
            const data = makeData({ FORMAT: testCase.version });
            const message = stakeMessage(testCase, SOURCE);
            const verifySpy = sinon.spy(ed25519, 'verify');
            await handler.parse(stakeParams(testCase, sign(CLAIM_KEY, message)), data, null);
            assert.strictEqual(data.STATUS, 'valid');
            assert.strictEqual(verifySpy.firstCall.args[0], message);
        });
    }
});

describe('STAKE key proof claims @regression @tier2', function () {
    let indexer, handler;
    useStakeHarness((h) => { ({ indexer, handler } = h); });

    it('STAKE v3 reports a malformed AMOUNT before a bad KEY_PROOF', async function () {
        const testCase = STAKE_CASES[1];
        prepareStake(indexer, testCase);
        stubActiveAt(sinon, KEY_PROOF_GATE, true);
        const data = makeData({ FORMAT: testCase.version });
        const badProof = sign(OTHER_KEY, stakeMessage(testCase, SOURCE));
        const params = stakeParams(testCase, badProof);
        params[1] = 'not-an-amount';
        const verifySpy = sinon.spy(ed25519, 'verify');

        await handler.parse(params, data, null);

        assert.strictEqual(data.STATUS, 'invalid: AMOUNT (format)');
        assert.strictEqual(verifySpy.called, false);
        assert.strictEqual(indexer.indexerDb.getContractStakeOwner.called, false);
    });

    it('rejects a valid victim proof replayed under a different SOURCE', async function () {
        stubActiveAt(sinon, KEY_PROOF_GATE, true);
        const victimProof = sign(CLAIM_KEY, stakeMessage(STAKE_CASES[0], SOURCE));
        const attacker = 'bcrt1qattacker000000000000000000000000000';
        const data = makeData({ FORMAT: 1, SOURCE: attacker });
        await handler.parse(stakeParams(STAKE_CASES[0], victimProof), data, null);
        assert.strictEqual(data.STATUS, 'invalid: KEY_PROOF (bad signature)');
    });
});

const DELEGATE_CASES = [
    { label: 'DELEGATE v0', version: 0, contract: false },
    { label: 'DELEGATE v1', version: 1, contract: true },
];

function prepareDelegate(indexer, testCase) {
    if(!testCase.contract) return;
    indexer.indexerDb.getAddressId.resolves(1);
    indexer.indexerDb.getTickerId.resolves(2);
    indexer.indexerDb.doQuery.resolves([{ 1: 1 }]);
}

function delegateParams(testCase, proof) {
    const params = testCase.contract
        ? ['1', CLAIM_PUBKEY, '5', 'TEST']
        : ['0', CLAIM_PUBKEY];
    if(proof !== undefined) params.push(proof);
    return params;
}

function delegateMessage(testCase) {
    return buildKeyProofMessage('regtest', 'BTC', SOURCE, 'DELEGATE', testCase.version,
        testCase.contract ? '5' : undefined, testCase.contract ? 'TEST' : undefined);
}

describe('DELEGATE key proof claims @regression @tier2', function () {
    let indexer, handler;
    useDelegateHarness((h) => { ({ indexer, handler } = h); });

    for(const testCase of DELEGATE_CASES) {
        it(testCase.label + ' keeps missing and extra trailing fields verdict-identical below the gate', async function () {
            prepareDelegate(indexer, testCase);
            const withoutProof = delegateData({ FORMAT: testCase.version });
            const withExtra = delegateData({ FORMAT: testCase.version });
            await handler.parse(delegateParams(testCase), withoutProof, null);
            await handler.parse(delegateParams(testCase, 'ignored-by-legacy-parser'), withExtra, null);
            assert.strictEqual(withoutProof.STATUS, 'valid');
            assert.deepStrictEqual(withExtra, withoutProof);
            assert.strictEqual(Object.hasOwn(withExtra, 'KEY_PROOF'), false);
        });

        it(testCase.label + ' requires KEY_PROOF before key ownership reads after activation', async function () {
            prepareDelegate(indexer, testCase);
            stubActiveAt(sinon, KEY_PROOF_GATE, true);
            const data = delegateData({ FORMAT: testCase.version });
            await handler.parse(delegateParams(testCase), data, null);
            assert.strictEqual(data.STATUS, 'invalid: KEY_PROOF (required)');
            const keyRead = testCase.contract
                ? indexer.indexerDb.getPubkeyId
                : indexer.indexerDb.getActiveStakeBySource;
            assert.strictEqual(keyRead.called, false);
        });

        it(testCase.label + ' rejects a signature made by another key after activation', async function () {
            prepareDelegate(indexer, testCase);
            stubActiveAt(sinon, KEY_PROOF_GATE, true);
            const data = delegateData({ FORMAT: testCase.version });
            const badProof = sign(OTHER_KEY, delegateMessage(testCase));
            await handler.parse(delegateParams(testCase, badProof), data, null);
            assert.strictEqual(data.STATUS, 'invalid: KEY_PROOF (bad signature)');
        });

        it(testCase.label + ' accepts the claimed key signature after activation', async function () {
            prepareDelegate(indexer, testCase);
            stubActiveAt(sinon, KEY_PROOF_GATE, true);
            const data = delegateData({ FORMAT: testCase.version });
            const message = delegateMessage(testCase);
            const verifySpy = sinon.spy(ed25519, 'verify');
            await handler.parse(delegateParams(testCase, sign(CLAIM_KEY, message)), data, null);
            assert.strictEqual(data.STATUS, 'valid');
            assert.strictEqual(verifySpy.firstCall.args[0], message);
        });
    }
});
