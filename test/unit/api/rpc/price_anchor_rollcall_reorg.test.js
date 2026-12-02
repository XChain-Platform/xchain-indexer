/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 * The federation-read JSON-RPC families for price batches, anchors, roll calls
 * and reorg history (src/api/rpc/price_batches.js, anchor.js, rollcall.js,
 * reorg_history.js), driven against the indexer double: each read resolves
 * through apiView(), binds the arguments its query layer expects, and keeps
 * price-batch rows when only their decoder landing times are unavailable.
 */

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const observability = require('../../../../src/observability/index.js');
const anchorActionQuery = require('../../../../src/actions/anchor/anchor_action_query');
const { buildPriceBatchesRpc } = require('../../../../src/api/rpc/price_batches.js');
const { buildAnchorRpc } = require('../../../../src/api/rpc/anchor.js');
const { buildRollcallRpc } = require('../../../../src/api/rpc/rollcall.js');
const { buildReorgHistoryRpc } = require('../../../../src/api/rpc/reorg_history.js');
const { ROLLCALL_ACTIVATION } = require('../../../../src/consensus/gates/rollcall_gate.js');
const { ROLLCALL_GATES_ACTIVATION } = require('../../../../src/consensus/gates/rollcall_gates_gate.js');
const { recordingView, fakeIndexer } = require('./helpers/fake_indexer.js');

const PK = 'ab'.repeat(32);
const NOT_READY = { error: 'indexer database not ready' };

describe('JSON-RPC price batch family @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('getpricebatches validates the window, reads valid batches over it and pages by truncation', async function () {
        const rows = [{ first_round: 3, last_round: 5, block_index: 9, action_index: 40 }];
        const view = recordingView({ getLatestBlockIndex: 20, getPriceBatchesOverlappingRange: rows });
        const decoderView = recordingView({ protocolTimesForStoredBlocks: new Map([[9, 1700000900]]) });
        const rpc = buildPriceBatchesRpc({ indexer: fakeIndexer({ view, decoderView }) });
        const res = await rpc.getpricebatches({ first_round: 1, last_round: 10, limit: 1 });
        assert.strictEqual(res.block_index, 20);
        assert.strictEqual(res.truncated, true);
        assert.strictEqual(res.batches.length, 1);
        assert.deepStrictEqual(view.calls[1], ['getPriceBatchesOverlappingRange', 'valid', 10, 1, 1]);
        assert.deepStrictEqual(await rpc.getpricebatches({ first_round: 5, last_round: 1 }), { error: 'first_round must not exceed last_round' });
        assert.deepStrictEqual(await buildPriceBatchesRpc({ indexer: fakeIndexer({ indexerDb: null }) }).getpricebatches({}), NOT_READY);
        sinon.stub(observability.getLogger(), 'error');
        view.getPriceBatchesOverlappingRange = async () => { throw new Error('x'); };
        assert.deepStrictEqual(await rpc.getpricebatches({ first_round: 1, last_round: 2 }), { error: 'failed to look up price batches' });
    });

    it('getpricebatches answers each batch landing block with its protocol time, the clock pushpricebatch carried', async function () {
        const rows = [
            { batch_first_round: 3, batch_last_round: 5, block_index: 9, action_index: 40 },
            { batch_first_round: 4, batch_last_round: 6, block_index: 9, action_index: 41 },
            { batch_first_round: 7, batch_last_round: 8, block_index: 12, action_index: 42 }
        ];
        const times = { 9: 1700000900, 12: false };
        const view = recordingView({ getLatestBlockIndex: 20, getPriceBatchesOverlappingRange: rows });
        // The decoder database, as block_parse.js reads the time the push carried.
        const decoderView = recordingView({ protocolTimesForStoredBlocks: (blocks) =>
            new Map(blocks.filter(block => times[block] !== false).map(block => [block, times[block]])) });
        const rpc = buildPriceBatchesRpc({ indexer: fakeIndexer({ view, decoderView }) });
        const res = await rpc.getpricebatches({ first_round: 1, last_round: 10 });
        assert.deepStrictEqual(res.batches.map(b => [b.first_round, b.block_index, b.block_time]),
            [[3, 9, 1700000900], [4, 9, 1700000900], [7, 12, null]]);
        assert.deepStrictEqual(decoderView.calls,
            [['protocolTimesForStoredBlocks', [9, 12]]]);
        const logError = sinon.stub(observability.getLogger(), 'error');
        decoderView.protocolTimesForStoredBlocks = async () => { throw new Error('x'); };
        const degraded = await rpc.getpricebatches({ first_round: 1, last_round: 2 });
        assert.strictEqual(degraded.block_index, 20);
        assert.deepStrictEqual(degraded.batches.map(b => [b.first_round, b.block_index, b.block_time]),
            [[3, 9, null], [4, 9, null], [7, 12, null]]);
        assert.strictEqual(logError.callCount, 1);
    });

    it('getpricebatchpayload rebuilds the committed valid batch body that pushpricebatch received', async function () {
        const rounds = [
            { round: 3, timestamp: 1700000000, btc_block_height: 700003,
              pairs: [{ pair: 'BTC/USD', price: '50000.00' }] },
            { round: 4, timestamp: 1700000600, btc_block_height: 700004,
              pairs: [{ pair: 'BTC/USD', price: '50001.00' }] }
        ];
        const sigs = [{ pubkey: 'ab'.repeat(32), sig: 'cd'.repeat(64) }];
        const row = { action_index: 40, batch_first_round: 3, batch_last_round: 4,
            round_count: 2, rounds_json: JSON.stringify(rounds), sigs_json: JSON.stringify(sigs),
            block_index: 9 };
        const view = recordingView({ findValidPriceBatchPayload: row, getPushGeneration: 7 });
        const decoderView = recordingView({ protocolTimeForStoredBlock: 1700000900 });
        const rpc = buildPriceBatchesRpc({ indexer: fakeIndexer({ view, decoderView,
            config: { COIN: 'DOGE' } }) });

        const body = await rpc.getpricebatchpayload({ action_index: 40 });
        assert.deepStrictEqual(body, {
            source_chain: 'DOGE', first_round: 3, last_round: 4, btc_block_height: 700004,
            rounds, block_time: 1700000900, sigs, action_index: 40, block_index: 9,
            push_generation: 7
        });
        assert.deepStrictEqual(view.calls, [
            ['getPushGeneration', 'DOGE'], ['findValidPriceBatchPayload', 40]
        ]);
        assert.deepStrictEqual(decoderView.calls, [['protocolTimeForStoredBlock', 9]]);
    });

    it('getpricebatchpayload refuses an invalid action index and an unknown or invalid batch', async function () {
        const view = recordingView({ getPushGeneration: 7, findValidPriceBatchPayload: null });
        const rpc = buildPriceBatchesRpc({ indexer: fakeIndexer({ view }) });
        assert.deepStrictEqual(await rpc.getpricebatchpayload({ action_index: 'bad' }),
            { error: 'action_index must be a non-negative integer' });
        assert.deepStrictEqual(await rpc.getpricebatchpayload({ action_index: 99 }),
            { error: 'valid price batch not found' });
    });
});

describe('JSON-RPC anchor family @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    const TXID = 'cd'.repeat(32);
    const checkpoint = { chain: 'BTC', network: 'regtest', block_index: 100, checkpoint_seq: 4 };

    it('getanchoraction runs the owned SQL through doQuery and answers checkpoint_anchored', async function () {
        const row = { txid: TXID, version: 0, status: 'valid', block_index: 50, payload_hash: 'ee'.repeat(32) };
        const view = recordingView({ getLatestBlockIndex: 60, doQuery: [row] });
        const rpc = buildAnchorRpc({ indexer: fakeIndexer({ view, config: { COIN: 'DOGE' } }) });
        const res = await rpc.getanchoraction(checkpoint);
        assert.strictEqual(res.exists, true);
        assert.strictEqual(res.checkpoint_anchored, true);
        assert.strictEqual(view.calls[1][0], 'doQuery');
        assert.strictEqual(view.calls[1][1], anchorActionQuery.ANCHOR_ACTIONS_SQL);
        assert.deepStrictEqual(view.calls[1][2].slice(0, 4), ['BTC', 'regtest', 100, 4]);
        view.doQuery = async () => [];
        const miss = await rpc.getanchoraction(checkpoint);
        assert.strictEqual(miss.exists, false);
        assert.strictEqual(miss.checkpoint_anchored, false);
        assert.ok((await rpc.getanchoraction({ chain: 'BTC' })).error);
    });

    it('getanchorconfirmations picks the paged SQL only when a cursor is given', async function () {
        const view = recordingView({ getLatestBlockIndex: 60, doQuery: [] });
        const rpc = buildAnchorRpc({ indexer: fakeIndexer({ view, config: { COIN: 'DOGE' } }) });
        const res = await rpc.getanchorconfirmations({ txid: TXID });
        assert.strictEqual(res.exists, false);
        assert.deepStrictEqual(view.calls[1], ['doQuery', anchorActionQuery.ANCHOR_BY_TXID_SQL, [TXID]]);
        await rpc.getanchorconfirmations({ txid: TXID, after_action_index: 12 });
        assert.deepStrictEqual(view.calls[3], ['doQuery', anchorActionQuery.ANCHOR_BY_TXID_AFTER_SQL, [TXID, 12]]);
        assert.ok((await rpc.getanchorconfirmations({ txid: 'nope' })).error);
    });

    it('getlatestanchor stays at one query for one row and many rows', async function () {
        const latest = {
            tx_hash: TXID, block_index_doge: 60, block_time: 1700000000, status: 'valid'
        };
        for (const rows of [[latest], [latest, latest, latest]]) {
            const view = recordingView({ doQuery: rows });
            const rpc = buildAnchorRpc({ indexer: fakeIndexer({ view }) });
            const res = await rpc.getlatestanchor({ network: 'regtest' });
            assert.strictEqual(res.exists, true);
            assert.deepStrictEqual(view.calls,
                [['doQuery', anchorActionQuery.LATEST_ANCHOR_SQL, ['regtest']]]);
        }
        const view = recordingView({ doQuery: [] });
        const rpc = buildAnchorRpc({ indexer: fakeIndexer({ view }) });
        assert.deepStrictEqual(await rpc.getlatestanchor({ network: 'testnet' }),
            { exists: false, network: 'testnet' });
        assert.ok((await rpc.getlatestanchor({})).error);
        assert.strictEqual(view.calls.length, 1, 'invalid requests must not query');
    });

    it('getarchiveanchor reads by content commitment and author', async function () {
        const view = recordingView({ getLatestBlockIndex: 60, getArchiveAnchorByContent: { head: null, chunks: [] } });
        const rpc = buildAnchorRpc({ indexer: fakeIndexer({ view, config: { COIN: 'DOGE' } }) });
        const body = Object.assign({ batch_crc32: 'deadbeef', match_count: 3, author: 'DAuthor' }, checkpoint);
        const res = await rpc.getarchiveanchor(body);
        assert.strictEqual(res.exists, false);
        assert.deepStrictEqual(view.calls[1], ['getArchiveAnchorByContent', 'BTC', 'regtest', 100, 4, 'deadbeef', 3, 'DAuthor']);
        assert.ok((await rpc.getarchiveanchor({ chain: 'BTC' })).error);
    });

    it('every anchor read refuses without a database and reports a throw', async function () {
        sinon.stub(observability.getLogger(), 'error');
        const notReady = buildAnchorRpc({ indexer: fakeIndexer({ indexerDb: null }) });
        const throwing = buildAnchorRpc({ indexer: fakeIndexer({ view: recordingView({ getLatestBlockIndex: () => { throw new Error('x'); } }) }) });
        const archive = Object.assign({ batch_crc32: 'deadbeef', match_count: 3, author: 'DAuthor' }, checkpoint);
        for (const [name, body, message] of [
            ['getanchoraction', checkpoint, 'failed to look up anchor action'],
            ['getanchorconfirmations', { txid: TXID }, 'failed to look up anchor confirmations'],
            ['getlatestanchor', { network: 'regtest' }, 'failed to look up latest anchor'],
            ['getarchiveanchor', archive, 'failed to look up archive anchor']
        ]) {
            assert.deepStrictEqual(await notReady[name](body), NOT_READY, name);
            assert.deepStrictEqual(await throwing[name](body), { error: message }, name);
        }
    });
});

describe('JSON-RPC roll-call family @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    const request = { network: 'regtest', epoch_height: 960, max_block_time: 1700000000, pubkeys: [PK], publishers: [] };

    it('getrollcallsigners answers the cut, tip, manifest hash and activation heights', async function () {
        const view = recordingView({ getLatestBlockIndex: 1000, getBlockTimeAtHeightOrNull: 1700000500,
                                     getRollcallWindowCut: 990, getRollcallSignersForKeys: [], getRollcallPublishers: [] });
        const rpc = buildRollcallRpc({ indexer: fakeIndexer({ view, config: { COIN: 'DOGE' } }), rollcallManifestHash: () => 'ff'.repeat(32) });
        const res = await rpc.getrollcallsigners(request);
        assert.strictEqual(res.hcut, 990);
        assert.strictEqual(res.tip_block_index, 1000);
        assert.strictEqual(res.tip_block_time, 1700000500);
        assert.strictEqual(res.manifest_hash, 'ff'.repeat(32));
        assert.strictEqual(res.rollcall_activation, ROLLCALL_ACTIVATION.regtest);
        assert.strictEqual(res.rollcall_gates_activation, ROLLCALL_GATES_ACTIVATION.regtest);
        assert.deepStrictEqual(res.signers, { [PK]: null });
        assert.deepStrictEqual(view.calls[2], ['getRollcallWindowCut', 1700000000]);
    });

    it('getrollcallsigners reports the registered mainnet activation rail', async function () {
        const view = recordingView({ getLatestBlockIndex: 1000, getBlockTimeAtHeightOrNull: 1700000500,
                                     getRollcallWindowCut: 990, getRollcallSignersForKeys: [], getRollcallPublishers: [] });
        const rpc = buildRollcallRpc({ indexer: fakeIndexer({ view, config: { COIN: 'DOGE', NETWORK: 'mainnet' } }),
                                       rollcallManifestHash: () => 'ff'.repeat(32) });
        const res = await rpc.getrollcallsigners(Object.assign({}, request, { network: 'mainnet' }));
        assert.strictEqual(res.rollcall_activation, ROLLCALL_ACTIVATION.mainnet);
        assert.strictEqual(res.rollcall_gates_activation, ROLLCALL_GATES_ACTIVATION.mainnet);
    });

    it('getrollcallsigners refuses off DOGE, without a database, and reports a throw', async function () {
        sinon.stub(observability.getLogger(), 'error');
        const btc = buildRollcallRpc({ indexer: fakeIndexer(), rollcallManifestHash: () => null });
        assert.deepStrictEqual(await btc.getrollcallsigners(request), { error: 'getrollcallsigners is DOGE-only' });
        const notReady = buildRollcallRpc({ indexer: fakeIndexer({ indexerDb: null, config: { COIN: 'DOGE' } }), rollcallManifestHash: () => null });
        assert.deepStrictEqual(await notReady.getrollcallsigners(request), NOT_READY);
        const throwing = buildRollcallRpc({ indexer: fakeIndexer({ view: recordingView({ getLatestBlockIndex: () => { throw new Error('x'); } }), config: { COIN: 'DOGE' } }),
                                            rollcallManifestHash: () => null });
        assert.deepStrictEqual(await throwing.getrollcallsigners(request), { error: 'failed to look up rollcall signers' });
    });

    it('getrollcalls and getrollcallabsences clamp to 20 by default and 100 at most', async function () {
        const view = recordingView({ getRollcalls: [{ epoch: 1 }], getRollcallAbsencesBySource: [{ epoch: 2 }] });
        const rpc = buildRollcallRpc({ indexer: fakeIndexer({ view }), rollcallManifestHash: () => null });
        assert.deepStrictEqual(await rpc.getrollcalls({}), { rollcalls: [{ epoch: 1 }] });
        assert.deepStrictEqual(await rpc.getrollcallabsences({ source: 'bc1q', limit: 5000 }), { absences: [{ epoch: 2 }] });
        assert.deepStrictEqual(view.calls, [['getRollcalls', 20], ['getRollcallAbsencesBySource', 'bc1q', 100]]);
        sinon.stub(observability.getLogger(), 'error');
        view.getRollcalls = async () => { throw new Error('x'); };
        view.getRollcallAbsencesBySource = async () => { throw new Error('x'); };
        assert.deepStrictEqual(await rpc.getrollcalls({}), { error: 'failed to look up roll calls' });
        assert.deepStrictEqual(await rpc.getrollcallabsences({ source: 'bc1q' }), { error: 'failed to look up roll call absences' });
        const notReady = buildRollcallRpc({ indexer: fakeIndexer({ indexerDb: null }), rollcallManifestHash: () => null });
        assert.deepStrictEqual(await notReady.getrollcalls({}), NOT_READY);
        assert.deepStrictEqual(await notReady.getrollcallabsences({}), NOT_READY);
    });

    it('roll-call listings reject malformed limits and absence sources before reading', async function () {
        const view = recordingView({});
        const rpc = buildRollcallRpc({ indexer: fakeIndexer({ view }), rollcallManifestHash: () => null });
        assert.deepStrictEqual(await rpc.getrollcalls({ limit: 0 }),
            { error: 'limit must be a positive integer' });
        assert.deepStrictEqual(await rpc.getrollcallabsences({ source: 7 }),
            { error: 'source must be a string of at most 255 characters' });
        assert.deepStrictEqual(await rpc.getrollcallabsences({ source: 'x'.repeat(256) }),
            { error: 'source must be a string of at most 255 characters' });
        assert.deepStrictEqual(view.calls, []);
    });
});

describe('JSON-RPC reorg history family @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('reads the decoder view, probes the live halt flag and matches an orphaned hash', async function () {
        const hash = 'ab'.repeat(32);
        const decoderView = recordingView({
            getReorgEventsSince: [{ id: 3, block_index: 40, data: JSON.stringify([{ block_index: 41, block_hash: hash }]) }],
            isReorgHalted: { halted: true }
        });
        const rpc = buildReorgHistoryRpc({ indexer: fakeIndexer({ decoderView }) });
        const res = await rpc.getreorghistory({ since_id: 0, block_index: 41, block_hash: hash, limit: 5 });
        assert.strictEqual(res.decoderReorgHalted, true);
        assert.strictEqual(res.matched, true);
        assert.deepStrictEqual(decoderView.calls.map(c => c[0]), ['getReorgEventsSince', 'isReorgHalted']);
        assert.deepStrictEqual(decoderView.calls[0], ['getReorgEventsSince', 0, 5]);
    });

    it('falls back to the indexer\'s last-known halt flag when the probe faults', async function () {
        const decoderView = recordingView({ getReorgEventsSince: [], isReorgHalted: () => { throw new Error('probe'); } });
        const probe = async (decoderReorgHalted) => buildReorgHistoryRpc({ indexer: fakeIndexer({ decoderView, decoderReorgHalted }) })
            .getreorghistory({});
        // no probe has ever read the marker: published as halted and flagged unverified
        const unread = await probe(null);
        assert.strictEqual(unread.decoderReorgHalted, true);
        assert.strictEqual(unread.decoderReorgHaltUnverified, true);
        // a confirmed last-known state is carried over unchanged and is not unverified
        const clear = await probe(false);
        assert.strictEqual(clear.decoderReorgHalted, false);
        assert.strictEqual(clear.decoderReorgHaltUnverified, false);
        const halted = await probe(true);
        assert.strictEqual(halted.decoderReorgHalted, true);
        assert.strictEqual(halted.decoderReorgHaltUnverified, false);
    });

    it('validates, refuses without the decoder database and reports a throw', async function () {
        sinon.stub(observability.getLogger(), 'error');
        const rpc = buildReorgHistoryRpc({ indexer: fakeIndexer({ decoderView: recordingView({ getReorgEventsSince: () => { throw new Error('x'); } }) }) });
        assert.deepStrictEqual(await rpc.getreorghistory({ since_id: -1 }), { error: 'since_id must be a non-negative integer' });
        assert.deepStrictEqual(await rpc.getreorghistory({}), { error: 'failed to look up reorg history' });
        assert.deepStrictEqual(await buildReorgHistoryRpc({ indexer: fakeIndexer({ decoderDb: null }) }).getreorghistory({}), { error: 'decoder database not ready' });
    });
});
