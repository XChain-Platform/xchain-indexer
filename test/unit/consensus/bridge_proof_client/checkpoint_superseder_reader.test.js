/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 **********************************************************************
 * Unit: mirrored checkpoint superseder scope
 */

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const sinon = require('sinon');

const anchors = require('../../../../src/db/anchors/index.js');
const { stubGate } = require('../../../helpers/gate_modules.js');
const { checkpointCanonical, selectCheckpoint } = require(
    '../../../../src/consensus/bridge_proof_client/checkpoint_source.js');

const KEY = crypto.generateKeyPairSync('ed25519');
const PUBKEY = KEY.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
const ROSTER = [{ pubkey: PUBKEY, source: 'validator-source', weight: '100' }];
const QUORUM_GATE = 'checkpoint_superseder_quorum_activation.CHECKPOINT_SUPERSEDER_QUORUM_ACTIVATION';
const MARKER_GATE = 'anchor_supersession_marker_activation.ANCHOR_SUPERSESSION_MARKER_ACTIVATION';

const CHECKPOINT_BASE = {
    chain: 'BTC', network: 'regtest', block_index: 100, checkpoint_seq: 10,
    snapshot_block: 100, block_hash: '1'.repeat(64), ledger_hash: '2'.repeat(64),
    actions_hash: '3'.repeat(64), contract_hash: '4'.repeat(64),
    state_root: 'a'.repeat(64), state_root_version: 2,
    block_merkle_root: 'b'.repeat(64), block_merkle_version: 1,
    supersedes_from: null, rules_digest: null,
};

function signedRow(overrides = {}){
    const row = Object.assign({}, CHECKPOINT_BASE, overrides);
    const sig = crypto.sign(null, Buffer.from(checkpointCanonical(row), 'utf8'), KEY.privateKey).toString('hex');
    row.validator_signatures = JSON.stringify([{ pubkey: PUBKEY, sig }]);
    return row;
}

function rosterDb(candidate, markers, rosterAt = () => ROSTER){
    return {
        getEarliestValidAnchorCheckpoint: async () => [],
        getMirroredStateCheckpointCandidates: async () => [candidate],
        getMirroredCheckpointSuperseders: async () => markers,
        getValidatorsByCapability: async (_capability, height) => rosterAt(height),
        getStakeWeightsByCapability: async (_capability, height) => rosterAt(height),
    };
}

function transfer(){
    return { src_chain: 'BTC', network: 'regtest', snapshot_block: 100 };
}

function context(db){
    return { indexerDb: db, coin: 'BTC', network: 'regtest', blockIndex: 200 };
}

describe('mirrored checkpoint superseder reader @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('queries every later superseding marker without candidate-page filters', async function(){
        const calls = [];
        const self = { mirrorDb: () => ({
            doQueryStrict: async (sql, params) => { calls.push({ sql, params }); return []; }
        }) };
        await anchors.getMirroredCheckpointSuperseders.call(self, 'BTC', 'regtest', 10, 100);
        assert.strictEqual(calls.length, 1);
        assert.match(calls[0].sql, /checkpoint_seq\s*>\s*\?/);
        assert.match(calls[0].sql, /supersedes_from\s*<=\s*\?/);
        assert.match(calls[0].sql, /SELECT \*/i);
        assert.doesNotMatch(calls[0].sql, /\bLIMIT\b|state_root\s+IS/i);
        assert.deepStrictEqual(calls[0].params, ['BTC', 'regtest', 10, 100]);
    });

    it('rejects a marker outside the eight-row candidate page', async function(){
        const candidate = signedRow();
        const marker = signedRow({ checkpoint_seq: 40, snapshot_block: 101,
            supersedes_from: 90, rules_digest: 'c'.repeat(64) });
        const db = rosterDb(candidate, [marker]);
        await assert.rejects(() => selectCheckpoint(transfer(), context(db)), err => {
            assert.strictEqual(err.code, 'CHECKPOINT_SUPERSEDED');
            assert.strictEqual(err.superseded_by_seq, 40);
            return true;
        });
    });

    it('fails closed when the consensus reader is absent', async function(){
        const candidate = signedRow();
        const db = {
            getEarliestValidAnchorCheckpoint: async () => [],
            getMirroredStateCheckpointCandidates: async () => [candidate],
            getValidatorsByCapability: async () => ROSTER,
            getStakeWeightsByCapability: async () => ROSTER,
        };
        await assert.rejects(() => selectCheckpoint(transfer(), context(db)), err => {
            assert.ok(err instanceof TypeError);
            assert.match(err.message, /getMirroredCheckpointSuperseders/);
            return true;
        });
    });

    it('ignores an unsigned marker outside the candidate page', async function(){
        const candidate = signedRow();
        const marker = Object.assign({}, CHECKPOINT_BASE, { checkpoint_seq: 40,
            supersedes_from: 90, rules_digest: 'c'.repeat(64), validator_signatures: '[]' });
        const picked = await selectCheckpoint(transfer(), context(rosterDb(candidate, [marker])));
        assert.strictEqual(picked.checkpoint_seq, 10);
    });

    it('ignores an unsigned marker inside the candidate page', async function(){
        const candidate = signedRow();
        const marker = Object.assign({}, CHECKPOINT_BASE, { checkpoint_seq: 40,
            supersedes_from: 90, rules_digest: 'c'.repeat(64), validator_signatures: '[]' });
        const db = rosterDb(candidate, []);
        db.getMirroredStateCheckpointCandidates = async () => [candidate, marker];
        const picked = await selectCheckpoint(transfer(), context(db));
        assert.strictEqual(picked.checkpoint_seq, 10);
    });

    it('defers when a marker roster is unavailable', async function(){
        const candidate = signedRow();
        const marker = signedRow({ checkpoint_seq: 40, snapshot_block: 101,
            supersedes_from: 90, rules_digest: 'c'.repeat(64) });
        const db = rosterDb(candidate, [marker], height => height === 100 ? ROSTER : []);
        await assert.rejects(() => selectCheckpoint(transfer(), context(db)), err => {
            assert.strictEqual(err.name, 'BridgeProofUnavailableError');
            return true;
        });
    });

    it('does not let a marker attached to an unverifiable candidate veto the pick', async function(){
        const bad = Object.assign({}, CHECKPOINT_BASE, { validator_signatures: '[]' });
        const marker = signedRow({ checkpoint_seq: 40, supersedes_from: 90,
            rules_digest: 'c'.repeat(64) });
        const db = rosterDb(bad, [marker]);
        assert.strictEqual(await selectCheckpoint(transfer(), context(db)), null);
    });

    it('keeps the legacy unsigned-marker refusal below the activation', async function(){
        stubGate(sinon, QUORUM_GATE, false);
        const candidate = signedRow();
        const marker = Object.assign({}, CHECKPOINT_BASE, { checkpoint_seq: 40,
            supersedes_from: 90, rules_digest: 'c'.repeat(64), validator_signatures: '[]' });
        await assert.rejects(() => selectCheckpoint(transfer(), context(rosterDb(candidate, [marker]))),
            err => err.code === 'CHECKPOINT_SUPERSEDED');
    });

    for(const coin of ['DOGE', 'LTC']){
        it('keeps mirrored-marker checking below the BTC-height activation on ' + coin, async function(){
            stubGate(sinon, MARKER_GATE, false).callsFake((_key, _network, _coin, h) => Number(h) >= 1000);
            const candidate = signedRow({ snapshot_block: 900 });
            const marker = signedRow({ checkpoint_seq: 40, snapshot_block: 901,
                supersedes_from: 90, rules_digest: 'c'.repeat(64) });
            const db = rosterDb(candidate, [marker]);
            sinon.spy(db, 'getMirroredCheckpointSuperseders');
            db.getValidAnchorCheckpointSuperseders = sinon.stub().resolves([]);
            const ctx = { indexerDb: db, coin, network: 'regtest', blockIndex: 6000000 };

            await assert.rejects(() => selectCheckpoint(transfer(), ctx),
                err => err.code === 'CHECKPOINT_SUPERSEDED');
            assert.ok(db.getMirroredCheckpointSuperseders.calledOnce);
            assert.ok(db.getValidAnchorCheckpointSuperseders.notCalled);
        });
    }
});
