// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// A fresh mirror copying capability_snapshots asks the hub's batch route for many snapshot
// blocks per proof request and reads its local keys once per flush, so neither count grows
// with the rows in the flush; a hub without the route is served by the single-block route.

'use strict';

const assert = require('assert');
const sinon = require('sinon');

const HubDbSync = require('../../../../../src/hub/hub_db_sync.js');
const { HUB_SCHEMA_VERSION } = require('../../../../../src/hub/hub_schema_version.js');
const proofBatch = require('../../../../../src/hub/hub_db_sync/barriers/capability_proof_batch.js');

const COLUMNS = ['id', 'snapshot_block', 'capability', 'signing_pubkey', 'amount', 'source'];
const BASE = 700;

function key(index) {
    return index.toString(16).padStart(64, '0');
}

// `blocks` snapshot blocks of `perBlock` rows each, ids in wire order.
function servedRows(blocks, perBlock, capability = 'cross_chain') {
    const rows = [];
    for (let b = 0; b < blocks; b++)
        for (let k = 0; k < perBlock; k++)
            rows.push({ id: rows.length + 1, snapshot_block: BASE + b, capability,
                signing_pubkey: key(k + 1), amount: '1', source: 'source-' + k });
    return rows;
}

function localMirror() {
    const mirror = { rows: [], keyReads: 0 };
    mirror.hubDb = {
        doQuery: sinon.stub().callsFake(async (sql, args) => {
            if (/^INSERT IGNORE INTO capability_snapshots/.test(sql)) return { affectedRows: 1 };
            if (/^SELECT snapshot_block, capability, signing_pubkey, source FROM capability_snapshots WHERE/.test(sql)) {
                mirror.keyReads++;
                return [];
            }
            if (/^SELECT MAX\(id\) AS max_id FROM capability_snapshots/.test(sql)) return [{ max_id: 0 }];
            return [];
        })
    };
    return mirror;
}

function batchAnswer(path) {
    const params = new URL(path, 'http://example.invalid').searchParams;
    const capability = params.get('capability');
    const pubkeys = String(params.get('pubkeys')).split(',');
    return {
        capability, chain: 'BTC', network: 'regtest',
        groups: [{ members: pubkeys.map(pubkey => ({ pubkey })), total: null, total_proof: null }],
        items: String(params.get('snapshot_blocks')).split(',').map(block => ({
            snapshot_block: Number(block), checkpoint: { block_index: Number(block) - 6 },
            block_index: Number(block) - 6, sub_roots: {}, group: 0,
        })),
    };
}

// A client whose judge fetches each row's proof as judgeMirrorResolvedRow does. Each
// judged row records whether its response named the row's proof capability and block.
function freshSync(mirror, served, batchRoute) {
    mirror.matched = [];
    const authoritativeDb = {
        verifyCapabilitySnapshotRow: sinon.stub().callsFake(async (row, options) => {
            const capability = proofBatch.proofCapability(row.capability);
            const response = await options.fetchProof(row.snapshot_block, capability, [row.signing_pubkey]);
            mirror.matched.push(response.capability === capability &&
                Number(response.snapshot_block) === Number(row.snapshot_block));
            return { verdict: 'verified' };
        })
    };
    const sync = new HubDbSync(mirror.hubDb, { hubUrl: 'http://hub.test', network: 'regtest', authoritativeDb });
    sinon.stub(sync, 'localColumns').resolves(new Set(COLUMNS));
    sinon.stub(sync, 'paceCapabilityProofRequest').resolves();
    sinon.stub(sync, 'httpGet').callsFake(async path => {
        if (path.includes('/hub-db/snapshot/capability_snapshots?'))
            return { schema_version: HUB_SCHEMA_VERSION, rows: served, watermark: 91 };
        if (path.includes('/capability_snapshot_proofs?')) return batchRoute(path);
        const params = new URL(path, 'http://example.invalid').searchParams;
        const pubkeys = String(params.get('pubkeys')).split(',');
        return { snapshot_block: Number(params.get('snapshot_block')), capability: params.get('capability'),
            proof: { members: pubkeys.map(pubkey => ({ pubkey })) } };
    });
    sinon.stub(sync, 'mirrorNetworkScope').resolves(null);
    sinon.stub(sync, 'reconcileForeignCapabilitySnapshots').resolves();
    sinon.stub(sync, 'releaseSnapshotWaiters').resolves();
    return sync;
}

function requests(sync, marker) {
    return sync.httpGet.getCalls().filter(call => call.args[0].includes(marker)).length;
}

async function drainOnce(sync) {
    sync._bootstrapping = true;
    try {
        return await sync.bootstrapTable('capability_snapshots');
    } finally {
        sync._bootstrapping = false;
        if (sync._capabilityProofRetryTimer !== null) clearTimeout(sync._capabilityProofRetryTimer);
        sync._capabilityProofRetryTimer = null;
    }
}

function httpError(status) {
    const error = new Error('HTTP ' + status);
    error.statusCode = status;
    return error;
}

async function flatAtTwoRowCounts() {
    const counts = [];
    for (const blocks of [2, 32]) {
        const mirror = localMirror();
        const sync = freshSync(mirror, servedRows(blocks, 10), async path => batchAnswer(path));
        assert.strictEqual(await drainOnce(sync), 91);
        assert.strictEqual(sync.hubDb.doQuery.getCalls()
            .filter(call => /^INSERT IGNORE INTO capability_snapshots/.test(call.args[0])).length, blocks * 10);
        assert.deepStrictEqual(mirror.matched, new Array(blocks * 10).fill(true));
        counts.push([requests(sync, '/capability_snapshot_proofs?'),
            requests(sync, '/capability_snapshot_proof?'), mirror.keyReads]);
    }
    assert.deepStrictEqual(counts, [[1, 0, 1], [1, 0, 1]]);
}

async function pagesPastTheBlockCap() {
    const mirror = localMirror();
    const sync = freshSync(mirror, servedRows(40, 2), async path => batchAnswer(path));
    assert.strictEqual(await drainOnce(sync), 91);
    const paths = sync.httpGet.getCalls().map(call => call.args[0])
        .filter(path => path.includes('/capability_snapshot_proofs?'));
    assert.strictEqual(paths.length, 2);
    for (const path of paths) assert.ok(Buffer.byteLength(path) <= 8000);
}

async function archiveSharesOracleProof() {
    const rows = servedRows(3, 4, 'oracle_publish').concat(servedRows(3, 4, 'archive_publish'))
        .map((row, index) => Object.assign({}, row, { id: index + 1 }));
    const mirror = localMirror();
    const sync = freshSync(mirror, rows, async path => batchAnswer(path));
    assert.strictEqual(await drainOnce(sync), 91);
    assert.strictEqual(requests(sync, '/capability_snapshot_proofs?'), 1);
    assert.strictEqual(requests(sync, '/capability_snapshot_proof?'), 0);
    assert.deepStrictEqual(mirror.matched, new Array(rows.length).fill(true));
}

async function fallsBackOnAnOldHub() {
    // A hub without the route answers 200 from its JSON-RPC router; one whose indexer lacks the method answers 501.
    const unrouted = { jsonrpc: '2.0', error: { code: -32600, message: 'Invalid Request, wrong version - undefined' }, id: null };
    const answers = [async () => unrouted, async () => { throw httpError(404); }, async () => { throw httpError(501); }];
    for (const answer of answers) {
        const mirror = localMirror();
        const sync = freshSync(mirror, servedRows(3, 2), answer);
        assert.strictEqual(await drainOnce(sync), 91);
        assert.strictEqual(requests(sync, '/capability_snapshot_proofs?'), 1);
        assert.strictEqual(requests(sync, '/capability_snapshot_proof?'), 3, 'one single-route request per block');
        assert.deepStrictEqual(mirror.matched, new Array(6).fill(true));
        assert.strictEqual(await drainOnce(sync), 91);
        assert.strictEqual(requests(sync, '/capability_snapshot_proofs?'), 1, 'the old hub is remembered');
    }
}

describe('capability proof batch route @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });
    it('proves a fresh flush with one batch request and one key read at 2 and 32 blocks', flatAtTwoRowCounts);
    it('pages a flush wider than the block cap within the path budget', pagesPastTheBlockCap);
    it('serves archive_publish rows from the oracle_publish request', archiveSharesOracleProof);
    it('falls back to the single-block route on a hub without the batch route', fallsBackOnAnOldHub);
});
