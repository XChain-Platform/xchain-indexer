// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// Each block of a batch answer becomes exactly the single-block route's response or the
// error status that route would have answered, so the verifier sees no new shape.

'use strict';

const assert = require('assert');
const sinon = require('sinon');

const proofBatch = require('../../../../../src/hub/hub_db_sync/barriers/capability_proof_batch.js');

const CAPABILITY = 'price';
const CHECKPOINT = { chain: 'BTC', network: 'testnet', block_index: 94, state_root: 'd'.repeat(64) };
const GROUP = { members: [{ pubkey: 'a'.repeat(64) }], total: '5', total_proof: { siblings: ['x'] } };

function body(items) {
    return { capability: CAPABILITY, chain: 'BTC', network: 'testnet', groups: [GROUP, null], items };
}

function rebuildsTheSingleRouteResponse() {
    const outcomes = proofBatch.batchOutcomes(CAPABILITY, [100], body([
        { snapshot_block: 100, checkpoint: CHECKPOINT, block_index: 94, sub_roots: { stakes_root: 'e' }, group: 0 },
    ]));
    assert.deepStrictEqual(outcomes.get('100').response, {
        snapshot_block: 100, capability: CAPABILITY, checkpoint: CHECKPOINT,
        proof: { chain: 'BTC', network: 'testnet', block_index: 94, sub_roots: { stakes_root: 'e' },
            members: GROUP.members, total: '5', total_proof: GROUP.total_proof },
    });
}

function mapsErrorsToTheSingleRouteStatus() {
    const outcomes = proofBatch.batchOutcomes(CAPABILITY, [100, 101, 102, 103, 104, 105], body([
        { snapshot_block: 100, error: 'SNAPSHOT_NOT_YET_CHECKPOINTED' },
        { snapshot_block: 101, error: 'PROOF_UNAVAILABLE' },
        { snapshot_block: 102, error: 'DEFERRED' },
        { snapshot_block: 103, checkpoint: CHECKPOINT, group: 1 },
        { snapshot_block: 104, checkpoint: CHECKPOINT, group: 7 },
    ]));
    const status = block => {
        const outcome = outcomes.get(String(block));
        return outcome.error ? outcome.error.statusCode : outcome.deferred ? 'deferred' : 'ok';
    };
    assert.deepStrictEqual([100, 101, 102, 103, 104, 105].map(status),
        [404, 503, 'deferred', 503, 503, 503]);
}

function treatsAForeignAnswerAsUnsupported() {
    // The last answer is what a hub without the route sends: its JSON-RPC router takes every unrouted path.
    const unroutedHub = { jsonrpc: '2.0', error: { code: -32600, message: 'Invalid Request, wrong version - undefined' }, id: null };
    for (const answer of [null, { capability: 'cross_chain', items: [], groups: [] }, { capability: CAPABILITY }, unroutedHub]) {
        const outcomes = proofBatch.batchOutcomes(CAPABILITY, [100], answer);
        assert.strictEqual(outcomes.get('100'), proofBatch.UNSUPPORTED);
    }
}

async function asksADeferredBlockFirstThenGivesUp() {
    const asked = [];
    const sync = {
        capabilityProofBatchUnsupported: () => false,
        fetchCapabilitySnapshotProofsBatch: sinon.stub().callsFake(async (capability, blocks) => {
            asked.push(blocks.slice());
            return proofBatch.batchOutcomes(capability, blocks, { capability, groups: [],
                items: blocks.map(block => ({ snapshot_block: block, error: 'DEFERRED' })) });
        }),
    };
    const load = proofBatch.createProofLoader(sync, CAPABILITY, [100, 101, 102], ['a'.repeat(64)]);
    await assert.rejects(load(101, ['a'.repeat(64)], () => {}), error => error.statusCode === 503);
    // 102 keeps its own deferred outcome until a row of that block reads it.
    assert.deepStrictEqual(asked, [[101, 102], [101]]);
}

describe('capability proof batch outcomes @regression @tier1', function () {
    it('rebuilds a proven block into the single route response', rebuildsTheSingleRouteResponse);
    it('maps every item error to the status the single route answers', mapsErrorsToTheSingleRouteStatus);
    it('treats an answer for another capability or shape as an unsupported route', treatsAForeignAnswerAsUnsupported);
    it('asks a deferred block again at the head of a request, then answers it unavailable',
        asksADeferredBlockFirstThenGivesUp);
});
