// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const sinon = require('sinon');
const quorum = require('../../../../src/actions/xexec/dispatch_quorum.js');
const Xexec = require('../../../../src/actions/xexec/index.js');
const swq = require('../../../../src/consensus/stake_weighted_quorum.js');
const gateRegistry = require('../../../../src/consensus/gate_registry.js');
const srb = require('../../../../src/consensus/snapshot_reorg_buffer.js');
const { UNARMED } = gateRegistry;
const GATE = 'dispatch_quorum.DISPATCH_SNAPSHOT_BURIAL_ACTIVATION';

function signer(source) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const pubkey = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
    return { privateKey, validator: { pubkey, source, weight: '100' } };
}

const oldSigner = signer('old');
const newSigner = signer('new');
// Mainnet snapshot heights at and above the 1.0.2 burial boundary, BTC 981500.
const declared = 981506;
const buried = 981500;

function fixture(coin = 'BTC', overrides = {}) {
    const handler = Object.create(Xexec.prototype);
    handler.config = { COIN: coin, NETWORK: 'mainnet' };
    handler.indexerDb = {
        getStakeWeightsByCapability: sinon.stub().resolves([]),
        getValidatorsByCapability: sinon.stub().resolves([]),
        getActiveCapabilityCount: sinon.stub().resolves(0),
    };
    const row = {
        call_id: 'c'.repeat(64), snapshot_block: declared, network: 'mainnet',
        source_chain: 'DOGE', source_action_index: 41, source_contract_index: 5,
        target_chain: coin, target_contract_index: 99, method: 'onArrival',
        params_json: '["x"]', gas_limit: 50000, cross_hops: 1,
        effective_time: 1700000000, ...overrides,
    };
    function set(height, validators, count = validators.length) {
        handler.indexerDb.getStakeWeightsByCapability.withArgs('cross_chain', height).resolves(validators);
        handler.indexerDb.getValidatorsByCapability.withArgs('cross_chain', height).resolves(validators);
        handler.indexerDb.getActiveCapabilityCount.withArgs('cross_chain', height).resolves(count);
    }
    function sign(who) {
        row.validator_signatures = JSON.stringify([{
            pubkey: who.validator.pubkey,
            sig: crypto.sign(null, Buffer.from(handler.canonical(row)), who.privateKey).toString('hex'),
        }]);
    }
    return { handler, row, set, sign, verify: () => quorum.verifyDispatchQuorum.call(handler, row) };
}

describe('XEXEC dispatch snapshot resolution @regression @tier3', function () {
    afterEach(() => sinon.restore());

    for (const weighted of [true, false]) {
        const mode = weighted ? 'weighted' : 'count';
        function selectMode() {
            sinon.stub(swq, 'isStakeWeightedQuorumActive').returns(weighted);
        }

        it(mode + ': accepts the BTC signer deactivated inside the burial window', async function () {
            selectMode();
            const f = fixture();
            f.set(buried, [oldSigner.validator]);
            f.set(declared, [newSigner.validator], 4);
            f.sign(oldSigner);
            const before = { ...f.row };
            const result = await f.verify();
            assert.strictEqual(result.quorumMet, true);
            assert.strictEqual(result.N, 1);
            assert.deepStrictEqual(result.validSigners, [oldSigner.validator.pubkey]);
            assert.deepStrictEqual(f.row, before, 'the declared signing bytes must stay unchanged');
            const db = f.handler.indexerDb;
            const read = weighted ? db.getStakeWeightsByCapability : db.getValidatorsByCapability;
            sinon.assert.calledOnceWithExactly(read, 'cross_chain', buried);
            if (!weighted) sinon.assert.calledOnceWithExactly(db.getActiveCapabilityCount, 'cross_chain', buried);
        });

        it(mode + ': rejects the BTC signer activated only inside the burial window', async function () {
            selectMode();
            const f = fixture();
            f.set(buried, [oldSigner.validator]);
            f.set(declared, [newSigner.validator]);
            f.sign(newSigner);
            const result = await f.verify();
            assert.strictEqual(result.synced, true);
            assert.strictEqual(result.quorumMet, false);
            assert.deepStrictEqual(result.validSigners, []);
        });

        for (const coin of ['DOGE', 'LTC']) {
            it(mode + ': keeps the declared mirror label on ' + coin, async function () {
                selectMode();
                const f = fixture(coin);
                f.set(declared, [oldSigner.validator]);
                f.set(buried, [newSigner.validator]);
                f.sign(oldSigner);
                const result = await f.verify();
                assert.strictEqual(result.quorumMet, true);
                const db = f.handler.indexerDb;
                const read = weighted ? db.getStakeWeightsByCapability : db.getValidatorsByCapability;
                sinon.assert.calledOnceWithExactly(read, 'cross_chain', declared);
                if (!weighted) sinon.assert.calledOnceWithExactly(db.getActiveCapabilityCount, 'cross_chain', declared);
            });
        }

        it(mode + ': defers an absent buried BTC set without falling back to the declared set', async function () {
            selectMode();
            const f = fixture();
            f.set(declared, [newSigner.validator]);
            f.sign(newSigner);
            assert.deepStrictEqual(await f.verify(), {
                synced: false, quorumMet: false, N: 0, validSigners: [], weighted,
            });
        });
    }

    it('uses buried weights when membership stays the same', async function () {
        sinon.stub(swq, 'isStakeWeightedQuorumActive').returns(true);
        const f = fixture();
        f.set(buried, [{ ...oldSigner.validator, weight: '90' }, { ...newSigner.validator, weight: '10' }]);
        f.set(declared, [{ ...oldSigner.validator, weight: '10' }, { ...newSigner.validator, weight: '90' }]);
        f.sign(oldSigner);
        assert.strictEqual((await f.verify()).quorumMet, true);
        f.sign(newSigner);
        assert.strictEqual((await f.verify()).quorumMet, false);
    });

    it('selects the weighted era at the declared height when burial crosses its boundary', async function () {
        sinon.stub(swq.STAKE_WEIGHTED_QUORUM_ACTIVATION, 'mainnet').value(declared);
        const f = fixture();
        f.set(buried, [oldSigner.validator]);
        f.set(declared, [newSigner.validator]);
        f.sign(oldSigner);
        const result = await f.verify();
        assert.strictEqual(result.weighted, true);
        assert.strictEqual(result.quorumMet, true);
        sinon.assert.notCalled(f.handler.indexerDb.getValidatorsByCapability);
    });

    it('clamps the buried BTC lookup at genesis', async function () {
        const f = fixture('BTC', { snapshot_block: 3, network: 'regtest' });
        f.set(0, [oldSigner.validator]);
        f.sign(oldSigner);
        assert.strictEqual((await f.verify()).quorumMet, true);
    });

    it('ships mainnet at the 1.0.2 heights, regtest at zero and testnet at its armed heights', function () {
        assert.deepStrictEqual(gateRegistry.get(GATE), {
            mainnet: 981500, 'BTC:mainnet': 981500, 'LTC:mainnet': 3235500, 'DOGE:mainnet': 6512500,
            'BTC:testnet': 166100, 'LTC:testnet': 5162100, 'DOGE:testnet': 68162700,
            testnet: UNARMED, regtest: 0,
        });
    });

    it('preserves the testnet declared lookup before its activation', async function () {
        const f = fixture('BTC', { network: 'testnet', snapshot_block: 166099 });
        f.set(166099, [oldSigner.validator]);
        f.set(166093, [newSigner.validator]);
        f.sign(oldSigner);
        assert.strictEqual((await f.verify()).quorumMet, true);
    });

    it('switches exactly at the declared activation height', async function () {
        const row = gateRegistry.get(GATE);
        sinon.stub(gateRegistry.registry, 'read').callThrough()
            .withArgs(GATE).returns({ ...row, 'BTC:testnet': declared });
        for (const height of [declared - 1, declared, declared + 1]) {
            const f = fixture('BTC', { network: 'testnet', snapshot_block: height });
            const lookup = height < declared ? height : height - 6;
            f.set(lookup, [oldSigner.validator]);
            f.sign(oldSigner);
            assert.strictEqual((await f.verify()).quorumMet, true, 'declared height ' + height);
        }
    });

    it('keeps unknown networks at the declared lookup', async function () {
        const f = fixture('BTC', { network: 'unknown' });
        f.set(declared, [oldSigner.validator]);
        f.sign(oldSigner);
        assert.strictEqual((await f.verify()).quorumMet, true);
    });

    it('rejects a signature over the buried label instead of the declared canonical', async function () {
        const f = fixture('BTC', { snapshot_block: buried });
        f.set(buried, [oldSigner.validator]);
        f.sign(oldSigner);
        f.row.snapshot_block = declared;
        const result = await f.verify();
        assert.strictEqual(result.synced, true);
        assert.strictEqual(result.quorumMet, false);
    });
});

describe('XEXEC dispatch burial gate dependencies', function () {
    afterEach(() => sinon.restore());

    it('keeps the declared lookup while the shared burial gate is unarmed', async function () {
        sinon.stub(swq, 'isStakeWeightedQuorumActive').returns(true);
        sinon.stub(srb.SNAPSHOT_BURIAL_ACTIVATION, 'mainnet').value(UNARMED);
        const f = fixture();
        f.set(declared, [oldSigner.validator]);
        f.set(buried, [newSigner.validator]);
        f.sign(oldSigner);
        assert.strictEqual((await f.verify()).quorumMet, true);
        sinon.assert.calledOnceWithExactly(f.handler.indexerDb.getStakeWeightsByCapability, 'cross_chain', declared);
    });

    it('reads the dispatch gate at the declared BTC height with no time clock', async function () {
        const gate = sinon.spy(gateRegistry, 'activeAt');
        const f = fixture();
        f.set(buried, [oldSigner.validator]);
        f.sign(oldSigner);
        assert.strictEqual((await f.verify()).quorumMet, true);
        sinon.assert.calledWithExactly(gate, GATE, 'mainnet', 'BTC', declared, null);
    });
});
