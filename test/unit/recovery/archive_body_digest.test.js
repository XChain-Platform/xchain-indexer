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
const zlib = require('zlib');
const crypto = require('crypto');
const sinon = require('sinon');
const gates = require('../../../src/consensus/gate_registry');
const eq = require('../../../src/consensus/equivocation_header.js');
const Recovery = require('../../../bin/recovery.js');
const { makeKeypair, signHex, buildBatch, rawMatch, SNAPSHOT_BLOCK } = require('../../fixtures/anchor-archive.js');
const { util, memDb, rewardBtcDbStub } = require('../../helpers/recovery_stubs.js');
const { forgeEqualCrcJson, crc32Hex } = require('../../helpers/crc32_collision.js');
const gzip = (json, level = 9) => zlib.gzipSync(Buffer.from(json), { level }).toString('base64url');

for(const version of [1, 3]) describe('archive body digest recovery v' + version, function(){
    let honest, json, forged, wrapper, oracleKeys, foldRaw;
    beforeEach(function(){
        const keys = () => Array.from({ length: 4 }, () => makeKeypair());
        oracleKeys = keys();
        honest = buildBatch(0, [rawMatch('m1')], oracleKeys, keys(), {
            bodyDigest: true,
            rewards: [{ validator_pubkey: 'a'.repeat(64), source: 'HonestReward',
                round_number: 7, reward_type: 'anchor_BTC', amount: '10.00000000',
                block_index: SNAPSHOT_BLOCK }]
        }).v1;
        json = zlib.gunzipSync(Buffer.from(honest.archive_b64, 'base64url')).toString('utf8');
        wrapper = null;
        if(version === 3){
            wrapper = { ...honest, state_root: 'd'.repeat(64), state_root_version: 1,
                block_merkle_root: 'e'.repeat(64), block_merkle_version: 1 };
            const raw = ['XCHECKPOINT', wrapper.chain, wrapper.network, wrapper.block_index,
                wrapper.block_hash, wrapper.ledger_hash, wrapper.actions_hash, wrapper.contract_hash,
                wrapper.checkpoint_seq, wrapper.snapshot_block, wrapper.state_root, 1, wrapper.block_merkle_root, 1,
                honest.match_batch_seq, honest.match_count, honest.batch_crc32, honest.total_chunks,
                crypto.createHash('sha256').update(json).digest('hex')].join('|');
            foldRaw = raw;
            const round = [wrapper.chain, wrapper.network, wrapper.block_index, wrapper.checkpoint_seq, honest.match_batch_seq].join('|');
            const canonical = eq.buildEquivCanonical(eq.ENGINE_TAGS.CHECKPOINT, round, 0, raw);
            honest.validator_signatures = JSON.stringify(oracleKeys.slice(0, 3).map(k => ({ pubkey: k.pubkey, sig: signHex(k, canonical) })));
            wrapper.validator_signatures = honest.validator_signatures;
            honest.version = 3; honest.chain = null; honest.action_index = 7;
        }
        const changed = forgeEqualCrcJson(json, body => { body.rewards[0].source = 'AttackerReward'; });
        assert.notStrictEqual(changed, json);
        assert.strictEqual(crc32Hex(changed), honest.batch_crc32);
        forged = Object.assign({}, honest, { archive_b64: gzip(changed) });
    });
    async function restore(heads){
        const btcDb = rewardBtcDbStub();
        const db = memDb(heads, []);
        const query = db.doQuery.bind(db);
        db.doQuery = async (sql, args) => /SELECT \* FROM anchor_actions/.test(sql) && /version = 3/.test(sql)
            ? [wrapper] : query(sql, args);
        const report = await new Recovery(db, { btcDb, util, log: () => {} }).run();
        assert.ok(btcDb.rewards.every(row => row.source_address !== 'AttackerReward'));
        return { report, btcDb };
    }
    for(const first of [true, false]) it('refuses equal-CRC forged rewards with forged head ' + (first ? 'first' : 'second'), async function(){
        const { report } = await restore(first ? [forged, honest] : [honest, forged]);
        assert.strictEqual(report.verified, 1);
        assert.strictEqual(report.failed.length, 1);
        assert.match(report.failed[0].reason, /wrapper signatures fail quorum/);
    });
    it('restores an honest digest-signed archive', async function(){
        const { report, btcDb } = await restore([honest]);
        assert.strictEqual(report.verified, 1);
        assert.strictEqual(btcDb.rewards.length, 1);
    });
    it('restores both honest re-gzip copies', async function(){
        const copy = Object.assign({}, honest, { archive_b64: gzip(json, 1) });
        assert.notStrictEqual(copy.archive_b64, honest.archive_b64);
        const { report } = await restore([honest, copy]);
        assert.strictEqual(report.verified, 2);
    });
    it('restores a legacy-signed wrapper', async function(){
        const keys = () => Array.from({ length: 4 }, () => makeKeypair());
        let { v1 } = buildBatch(1, [rawMatch('m2')], keys(), keys());
        if(version === 3){
            const round = [wrapper.chain, wrapper.network, wrapper.block_index, wrapper.checkpoint_seq, honest.match_batch_seq].join('|');
            const canonical = eq.buildEquivCanonical(eq.ENGINE_TAGS.CHECKPOINT, round, 0, foldRaw.slice(0, -65));
            const sigs = JSON.stringify(oracleKeys.slice(0, 3).map(k => ({ pubkey: k.pubkey, sig: signHex(k, canonical) })));
            v1 = { ...honest, validator_signatures: sigs };
            wrapper.validator_signatures = sigs;
        }
        assert.strictEqual((await restore([v1])).report.verified, 1);
    });
    it('refuses a digest-signed wrapper while the gate is inactive', async function(){
        const active = sinon.stub(gates, 'activeAt').callThrough();
        active.withArgs('archive_body_digest_activation.ARCHIVE_BODY_DIGEST_ACTIVATION').returns(false);
        try {
            const { report, btcDb } = await restore([honest]);
            assert.strictEqual(report.verified, 0);
            assert.match(report.failed[0].reason, /wrapper signatures fail quorum/);
            assert.strictEqual(btcDb.rewards.length, 0);
        } finally { active.restore(); }
    });

});
