'use strict';

const assert = require('assert');
const crypto = require('crypto');
const sinon = require('sinon');
const { stubGate } = require('../../../helpers/gate_modules.js');
const { checkpointCanonical, selectCheckpoint } = require(
    '../../../../src/consensus/bridge_proof_client/checkpoint_source.js');

const MARKER_GATE = 'anchor_supersession_marker_activation.ANCHOR_SUPERSESSION_MARKER_ACTIVATION';
const KEY = crypto.generateKeyPairSync('ed25519');
const PUBKEY = KEY.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
const ROSTER = [{ pubkey: PUBKEY, source: 'validator-source', weight: '100' }];
const CANDIDATE = {
    chain: 'BTC', network: 'regtest', block_index: 100, checkpoint_seq: 100,
    snapshot_block: 100, block_hash: '1'.repeat(64), ledger_hash: '2'.repeat(64),
    actions_hash: '3'.repeat(64), contract_hash: '4'.repeat(64),
    state_root: 'a'.repeat(64), state_root_version: 2,
    block_merkle_root: 'b'.repeat(64), block_merkle_version: 1,
    supersedes_from: null, rules_digest: null,
};
const MARKER = {
    chain: 'BTC', network: 'regtest', block_index: 120, checkpoint_seq: 120,
    snapshot_block: 120, supersedes_from: 90, rules_digest: 'c'.repeat(64),
};

function signedCandidate(){
    const row = { ...CANDIDATE };
    const signature = crypto.sign(null, Buffer.from(checkpointCanonical(row), 'utf8'), KEY.privateKey);
    row.validator_signatures = JSON.stringify([{ pubkey: PUBKEY, sig: signature.toString('hex') }]);
    return row;
}

function context(anchors, mirrored){
    return {
        coin: 'BTC', network: 'regtest', blockIndex: 200,
        indexerDb: {
            getEarliestValidAnchorCheckpoint: async () => anchors,
            getMirroredStateCheckpointCandidates: async () => mirrored,
            getValidAnchorCheckpointSuperseders: async () => [MARKER],
            getValidatorsByCapability: async () => ROSTER,
            getStakeWeightsByCapability: async () => ROSTER,
        }
    };
}

describe('anchored checkpoint supersession marker @regression @tier1', function(){
    afterEach(() => sinon.restore());

    it('removes the superseded checkpoint identically from anchor, mirror, and merged sources', async function(){
        stubGate(sinon, MARKER_GATE, true);
        const transfer = { transfer_id: 'transfer', src_chain: 'BTC', network: 'regtest', snapshot_block: 90 };
        const mirrored = signedCandidate();
        assert.strictEqual(await selectCheckpoint(transfer, context([CANDIDATE], [])), null);
        assert.strictEqual(await selectCheckpoint(transfer, context([], [mirrored])), null);
        assert.strictEqual(await selectCheckpoint(transfer, context([CANDIDATE], [mirrored])), null);
    });
});
