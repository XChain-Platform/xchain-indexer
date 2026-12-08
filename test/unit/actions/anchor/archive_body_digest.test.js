'use strict';

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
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
const { createBaseData } = require('../../../fixtures/mocks.js');
const { forgeEqualCrcJson, crc32Hex } = require('../../../helpers/crc32_collision.js');
const { armAnchor, disarmAnchor, v1Params, gz64, ARCHIVE_JSON } = require('./anchor.test/helpers/anchor_fixtures.js');
const { v3Params, vectors } = require('./anchor.test/helpers/anchor_v3_fixtures.js');
const { archiveCanonicalSuffix } = require('../../../../src/actions/anchor/v3_canonical.js');
const { reassembleAtChunk } = require('../../../../src/actions/anchor/reassembly.js');
const gates = require('../../../../src/consensus/gate_registry');
const KEY = 'archive_body_digest_activation.ARCHIVE_BODY_DIGEST_ACTIVATION';
const digest = json => crypto.createHash('sha256').update(json, 'utf8').digest('hex');

describe('archive body digest live acceptance', function(){
    let ctx;
    beforeEach(function(){
        ctx = armAnchor();
        sinon.stub(gates, 'activeAt').callThrough().withArgs('anchor_fold_activation.ANCHOR_FOLD_ACTIVATION').returns(true);
    });
    afterEach(function(){ disarmAnchor(ctx); });
    function wire(version, json, body, present = true, chunks = 1){
        if(version === 1){
            const p = v1Params(json, { seq: '100', total_chunks: String(chunks), archive_b64: body });
            if(present) p.splice(14, 0, digest(json));
            return p;
        }
        const p = v3Params();
        const i = p.indexOf(vectors.fixture.bundle_v3.batch_crc32);
        p[i - 1] = String(JSON.parse(json).matches.length);
        p[i] = crc32Hex(json); p[i + 1] = String(chunks); p[i + 2] = body;
        if(present) p.splice(i + 2, 0, digest(json));
        return p;
    }
    async function parse(version, p){
        const data = createBaseData({ ACTION: 'ANCHOR', FORMAT: version, COIN: 'DOGE', ACTION_INDEX: 7 });
        await ctx.handler.parse(p, data, null);
        return data;
    }
    it('pins the activation map', function(){
        const row = gates.get(KEY);
        assert.strictEqual(row.mainnet, 981500); assert.strictEqual(row.testnet, 9999999999); assert.strictEqual(row.regtest, 0);
    });
    it('appends exactly one canonical segment only when present', function(){
        const a = { MATCH_BATCH_SEQ: 1, MATCH_COUNT: 1, BATCH_CRC32: 'DEADBEEF', TOTAL_CHUNKS: 1 };
        assert.strictEqual(archiveCanonicalSuffix(a), '|1|1|deadbeef|1');
        assert.strictEqual(archiveCanonicalSuffix({ ...a, BODY_SHA256: digest(ARCHIVE_JSON) }), '|1|1|deadbeef|1|' + digest(ARCHIVE_JSON));
    });
    it('uses the wrapper BTC snapshot height for the v3 digest gate', function(){
        const { foldArchiveReason } = require('../../../../src/actions/anchor/v3/v3_archive_check.js');
        const archive = { MATCH_BATCH_SEQ: 0, MATCH_COUNT: 1, BATCH_CRC32: crc32Hex(ARCHIVE_JSON),
            TOTAL_CHUNKS: 1, ARCHIVE_B64: gz64(ARCHIVE_JSON), BODY_SHA256: digest(ARCHIVE_JSON) };
        gates.activeAt.withArgs(KEY).callsFake((key, network, coin, height) => {
            assert.strictEqual(coin, 'BTC');
            return height >= 150;
        });
        assert.match(foldArchiveReason(ctx.handler, archive, { BLOCK_INDEX: 999, SNAPSHOT_BLOCK: 200 },
            { SNAPSHOT_BLOCK: 100 }), /not active/);
        assert.strictEqual(foldArchiveReason(ctx.handler, archive, { BLOCK_INDEX: 1, SNAPSHOT_BLOCK: 1 },
            { SNAPSHOT_BLOCK: 200 }), null);
    });
    for(const version of [1, 3]){
        it('v' + version + ' accepts matching digest and persists it', async function(){
            const data = await parse(version, wire(version, ARCHIVE_JSON, gz64(ARCHIVE_JSON)));
            assert.strictEqual(data.STATUS, 'valid');
            const rows = ctx.indexer.indexerDb.createAnchorAction.getCalls().map(c => c.args[0]);
            assert.ok(rows.some(row => row.BODY_SHA256 === digest(ARCHIVE_JSON)));
            assert.ok(ctx.verifyStub.getCalls().some(c => c.args[0].includes('|' + digest(ARCHIVE_JSON))));
        });
        it('v' + version + ' refuses an equal-CRC body forgery', async function(){
            const forged = forgeEqualCrcJson(ARCHIVE_JSON, body => { body.rewards = ['forged']; });
            const data = await parse(version, wire(version, ARCHIVE_JSON, gz64(forged)));
            assert.match(data.STATUS, /BODY_SHA256.*mismatch/);
        });
        it('v' + version + ' preserves the no-digest path', async function(){
            assert.strictEqual((await parse(version, wire(version, ARCHIVE_JSON, gz64(ARCHIVE_JSON), false))).STATUS, 'valid');
        });
        it('v' + version + ' refuses a digest on unarmed testnet', async function(){
            ctx.handler.config.NETWORK = 'testnet';
            const p = wire(version, ARCHIVE_JSON, gz64(ARCHIVE_JSON));
            p[version === 1 ? 2 : 1] = 'testnet';
            const active = gates.activeAt;
            active.withArgs('anchor_activation.ANCHOR_ACTIVATION').returns(true);
            active.withArgs('anchor_fold_activation.ANCHOR_FOLD_ACTIVATION').returns(true);
            const data = await parse(version, p);
            assert.match(data.STATUS, /BODY_SHA256.*not active/);
        });
        for(const forged of [false, true]) it('v' + version + ' checks chunked head-last ' + (forged ? 'forgery' : 'honest body'), async function(){
            const json = forged ? forgeEqualCrcJson(ARCHIVE_JSON, b => { b.rewards = ['forged']; }) : ARCHIVE_JSON;
            const b64 = gz64(json), cut = Math.floor(b64.length / 2);
            ctx.indexer.indexerDb.getAnchorChunks.resolves([{ chunk_index: 1, total_chunks: 2, archive_b64: b64.slice(cut) }]);
            assert.strictEqual((await parse(version, wire(version, ARCHIVE_JSON, b64.slice(0, cut), true, 2))).STATUS, 'valid');
            assert.strictEqual(ctx.indexer.indexerDb.setAnchorArchiveStatus.called, forged);
        });
        for(const forged of [false, true]) it('v' + version + ' checks chunked head-first ' + (forged ? 'forgery' : 'honest body'), async function(){
            const json = forged ? forgeEqualCrcJson(ARCHIVE_JSON, b => { b.rewards = ['forged']; }) : ARCHIVE_JSON;
            const b64 = gz64(json), cut = Math.floor(b64.length / 2);
            ctx.indexer.indexerDb.getAnchorChunks.resolves([{ chunk_index: 1, total_chunks: 2, archive_b64: b64.slice(cut) }]);
            ctx.indexer.indexerDb.getStatusString = sinon.stub().resolves('valid');
            const parent = { version, action_index: 7, status_id: 1, block_index_doge: 100, chain: 'BTC',
                total_chunks: 2, archive_b64: b64.slice(0, cut), batch_crc32: crc32Hex(ARCHIVE_JSON),
                body_sha256: digest(ARCHIVE_JSON), match_count: 1 };
            await reassembleAtChunk(ctx.handler, { STATUS: 'valid', MATCH_BATCH_SEQ: 0, BLOCK_INDEX: 100 }, parent, null, null);
            assert.strictEqual(ctx.indexer.indexerDb.setAnchorArchiveStatus.called, forged);
        });
    }
});
