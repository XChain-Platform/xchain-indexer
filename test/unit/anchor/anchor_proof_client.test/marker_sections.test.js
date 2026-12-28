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

const assert = require('assert');
const sinon = require('sinon');
const { stubGate } = require('../../../helpers/gate_modules.js');
const { judgeAnchors } = require('../../../../src/consensus/doge_peer_clients/anchor_proof_client/binding.js');
const { proveRow } = require('../../../../src/consensus/anchor_reward_derive/mint_row.js');
const markers = require('../../../../src/db/anchors/marker_sections.js');
const anchors = require('../../../../src/db/anchors/index.js');
const anchorSql = require('../../../../src/db/anchor_sql.js');
const { validateAnchorActionParams } = require('../../../../src/actions/anchor/anchor_action_query.js');

const SNAP = 150208;
const PUB = 'aa'.repeat(32);

function section(version){
    return { status: 'valid', version, checkpoint_chain: 'BTC', checkpoint_network: 'regtest', block_index: SNAP,
        checkpoint_seq: SNAP, snapshot_block: SNAP, publisher: PUB, match_batch_seq: null, block_index_doge: 100,
        confirmations: 60 };
}

function judge(version, flags){
    return judgeAnchors([section(version)], Object.assign({ rewardType: 'anchor_bundle', roundReference: SNAP,
        snapshotBlock: SNAP, publisher: PUB, network: 'regtest', minConfirmations: 60 }, flags));
}

async function provenAt(snapshotBlock, network){
    const seen = [];
    await proveRow({ reward_type: 'anchor_bundle', round_reference: snapshotBlock, snapshot_block: snapshotBlock,
        publisher: PUB, network, doge_anchor_txid: 'a'.repeat(64) },
    { blockIndex: snapshotBlock + 500, minConfirmations: 60, legacyAnchorRewardPin: false,
        proof: { proveMined: async (expect) => { seen.push(expect); return 'verified'; } } });
    return seen[0].markerSections;
}

async function writeStatement(exists){
    const calls = [];
    await anchors.createAnchorAction.call({ config: { NETWORK: 'regtest' }, normalizeDataValues: (d) => d,
        createStatus: async () => 1, doQuery: async (sql, args) => { calls.push({ sql, args });
            return exists && calls.length === 1 ? [{ action_index: 9 }] : []; } },
    { ACTION_INDEX: 9, FORMAT: 4, STATUS: 'valid', BLOCK_INDEX: 100, SUPERSEDES_FROM: '450', RULES_DIGEST: 'c'.repeat(64) });
    return calls[1];
}

describe('supersession marker sections @regression @tier1', function(){
    afterEach(() => sinon.restore());

    it('judges a version 4 section only under an exact true flag', function(){
        assert.strictEqual(judge(4, { markerSections: true }), 'verified');
        for(const flag of [undefined, null, false, 1, 'true'])
            assert.strictEqual(judge(4, { markerSections: flag }), 'rejected');
        assert.strictEqual(judge(0, { markerSections: false }), 'verified');
        assert.strictEqual(judge(0, { markerSections: true }), 'verified');
    });

    it('hands the proof client the gate verdict at the reward snapshot block', async function(){
        assert.strictEqual(await provenAt(982271, 'mainnet'), false);
        assert.strictEqual(await provenAt(982272, 'mainnet'), false);
        assert.strictEqual(await provenAt(982273, 'mainnet'), false);
        assert.strictEqual(await provenAt(169120, 'testnet'), false);
        assert.strictEqual(await provenAt(169121, 'testnet'), false);
        assert.strictEqual(await provenAt(169122, 'testnet'), false);
        assert.strictEqual(await provenAt(1000000, 'testnet4'), false);
        assert.strictEqual(await provenAt(1000000, 'regtest'), false);
        stubGate(sinon, markers.SUPERSESSION_MARKER_GATE, false)
            .callsFake((key, network, coin, height) => coin === 'BTC' && height >= 2000);
        assert.strictEqual(await provenAt(1999, 'regtest'), false);
        assert.strictEqual(await provenAt(2000, 'regtest'), true);
    });

    it('widens a version filter only on a network that arms the gate', function(){
        assert.strictEqual(markers.withMarkerSections('a.version IN (0, 1, 3)', 'regtest'), 'a.version IN (0, 1, 3)');
        assert.match(validateAnchorActionParams({ chain: 'BTC', network: 'regtest', block_index: 1,
            checkpoint_seq: 1, version: 4 }).error, /version must be one of 0, 1, 3$/);
        stubGate(sinon, markers.SUPERSESSION_MARKER_GATE, true);
        assert.strictEqual(markers.withMarkerSections('a.version IN (0, 1, 3)', 'regtest'),
            '(a.version IN (0, 1, 3) OR (a.version = 4 AND a.state_root IS NOT NULL))');
        assert.strictEqual(validateAnchorActionParams({ chain: 'BTC', network: 'regtest', block_index: 1,
            checkpoint_seq: 1, version: 4 }).ok, true);
    });

    it('stores the marker pair only on a network that arms the gate', async function(){
        for(const exists of [false, true]){
            const { sql, args } = await writeStatement(exists);
            assert.doesNotMatch(sql, /supersedes_from|rules_digest/);
            assert.strictEqual((sql.match(/\?/g) || []).length, args.length);
        }
        stubGate(sinon, markers.SUPERSESSION_MARKER_GATE, true);
        for(const exists of [false, true]){
            const { sql, args } = await writeStatement(exists);
            assert.match(sql, /body_sha256(=\?)?, supersedes_from(=\?)?, rules_digest/);
            assert.strictEqual((sql.match(/\?/g) || []).length, args.length);
            const at = args.indexOf(450);
            assert.deepStrictEqual(args.slice(at, at + 2), [450, 'c'.repeat(64)]);
            assert.strictEqual(at, 29);
        }
    });

    it('keeps version 4 out of the statements served while the gate is unarmed', function(){
        assert.deepStrictEqual(anchorSql.CHECKPOINT_VERSIONS, [0, 1, 3]);
        for(const sql of [anchorSql.ANCHOR_ACTIONS_SQL, anchorSql.LATEST_ANCHOR_SQL])
            assert.ok(!sql.includes(markers.MARKER_SECTION_SQL));
        for(const sql of [anchorSql.ANCHOR_ACTIONS_WITH_MARKERS_SQL, anchorSql.LATEST_ANCHOR_WITH_MARKERS_SQL])
            assert.ok(sql.includes(markers.MARKER_SECTION_SQL));
    });
});
