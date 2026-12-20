'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const assert = require('assert');
const sinon = require('sinon');
const HubDbSync = require('../../../../../src/hub/hub_db_sync.js');
const merkle = require('../../../../../src/consensus/merkle.js');

const NETWORK = 'regtest';

function leafHex(kind, rowJson){
    return merkle.toHex(merkle.leafHash(merkle.joinFields(['XCAROW', '1', kind, rowJson])));
}

// An archive body and its batch and leaf rows built the way the hub row store builds them:
// rows enumerated in ARCHIVE_ROW_KINDS order, row_json is JSON.stringify of each row.
function honestArchive(){
    const body = {
        network: NETWORK,
        matches: [{ match_id: 'm1', amount: '1.5' }, { match_id: 'm2', memo: 'snow \u2603 rocket \u{1F680}' }],
        rewards: [{ reward_type: 'anchor', round_number: 7, validator_pubkey: 'ab'.repeat(16), round_qualifier: '' }],
        price_snapshots: [{ round_number: 7, coin_pair: 'BTC/DOGE', price: '123.45' },
            { round_number: 8, coin_pair: 'BTC/DOGE', price: '124.00' }]
    };
    const rowRoot = merkle.archiveRowRoot(body);
    const rows = [];
    for(const kind of merkle.ARCHIVE_ROW_KINDS){
        for(const row of body[kind] || []){
            const rowJson = JSON.stringify(row);
            rows.push({ network: NETWORK, row_root: rowRoot, leaf_index: rows.length, kind,
                row_key: JSON.stringify([String(rows.length)]), row_json: rowJson, leaf_hash: leafHex(kind, rowJson) });
        }
    }
    const batch = { network: NETWORK, row_root: rowRoot, author: 'cd'.repeat(32), batch_seq: 3,
        row_count: rows.length, match_count: body.matches.length, body_json: JSON.stringify(body),
        status: 'anchored', anchor_txid: 'ef'.repeat(32), doge_block: 900 };
    return { body, batch, rows };
}

// A mirror whose local anchor_root_batches holds `held` (or nothing), with every write recorded.
function makeSync(held){
    const reads = [];
    const writes = [];
    const hubDb = {
        doQuery: sinon.spy(async (sql, args) => {
            reads.push(sql);
            if(/FROM anchor_root_batches/.test(sql))
                return held && args[0] === held.network && args[1] === held.row_root ? [held] : [];
            return [];
        }),
        doQueryStrict: sinon.spy(async (sql, args) => { writes.push({ sql, args }); return { affectedRows: 1 }; })
    };
    const sync = new HubDbSync(hubDb, { hubUrl: 'http://hub.test', network: NETWORK, coin: 'DOGE' });
    sinon.stub(sync, 'refuseForeignChainRow').returns(false);
    sinon.stub(sync, 'refuseForeignNetworkRow').resolves(false);
    sinon.stub(sync, 'localColumns').callsFake(async table => new Set(table === 'anchor_root_batches'
        ? ['network', 'row_root', 'author', 'batch_seq', 'row_count', 'match_count', 'body_json', 'status', 'anchor_txid', 'doge_block']
        : ['network', 'row_root', 'leaf_index', 'kind', 'row_key', 'row_json', 'leaf_hash']));
    return { sync, reads, writes };
}

describe('HubDbSync anchored root mirror admits honest batches and leaves @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('admits an honest anchored batch and writes it', async function () {
        const { batch } = honestArchive();
        const { sync, writes } = makeSync(null);
        assert.notStrictEqual(await sync.applyRow('anchor_root_batches', batch), false);
        assert.strictEqual(writes.length, 1);
        assert.match(writes[0].sql, /^INSERT INTO anchor_root_batches /);
    });

    it('admits every honest leaf under its held batch with one batch read', async function () {
        const { batch, rows } = honestArchive();
        const { sync, writes, reads } = makeSync(batch);
        for(const row of rows)
            assert.notStrictEqual(await sync.applyRow('anchor_root_rows', row), false, 'leaf ' + row.leaf_index);
        assert.strictEqual(writes.length, rows.length);
        assert.strictEqual(reads.filter(sql => /FROM anchor_root_batches/.test(sql)).length, 1);
    });

    it('covers a body whose row count is not a power of two and carries a 4-byte character', function () {
        const { rows } = honestArchive();
        assert.strictEqual(rows.length, 5);
        assert(rows.some(row => /\u{1F680}/u.test(row.row_json)));
    });
});

describe('HubDbSync anchored root mirror refuses batches that do not reproduce their root @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('refuses an anchored batch whose body does not reproduce its row_root', async function () {
        const { batch } = honestArchive();
        const { sync, writes } = makeSync(null);
        assert.strictEqual(await sync.applyRow('anchor_root_batches',
            Object.assign({}, batch, { row_root: '11'.repeat(32) })), false);
        assert.strictEqual(writes.length, 0);
    });

    it('refuses an anchored batch whose body was swapped under an honest root', async function () {
        const { batch, body } = honestArchive();
        const swapped = Object.assign({}, body, { matches: [{ match_id: 'forged' }].concat(body.matches.slice(1)) });
        const { sync, writes } = makeSync(null);
        assert.strictEqual(await sync.applyRow('anchor_root_batches',
            Object.assign({}, batch, { body_json: JSON.stringify(swapped) })), false);
        assert.strictEqual(writes.length, 0);
    });

    it('refuses an anchored batch whose row_count differs from its body', async function () {
        const { batch } = honestArchive();
        const { sync } = makeSync(null);
        assert.strictEqual(await sync.anchoredRootRowAllowed('anchor_root_batches',
            Object.assign({}, batch, { row_count: batch.row_count + 1 })), false);
    });

    it('refuses an anchored batch whose match_count or network differs from its body', async function () {
        const { batch } = honestArchive();
        const { sync } = makeSync(null);
        assert.strictEqual(await sync.anchoredRootRowAllowed('anchor_root_batches',
            Object.assign({}, batch, { match_count: 0 })), false);
        assert.strictEqual(await sync.anchoredRootRowAllowed('anchor_root_batches',
            Object.assign({}, batch, { network: 'testnet' })), false);
    });

    it('refuses a batch whose body is not an archive body, without throwing', async function () {
        const { batch } = honestArchive();
        const { sync } = makeSync(null);
        for(const bodyJson of ['{not json', '', null, '[]', '{"matches":"x"}'])
            assert.strictEqual(await sync.anchoredRootRowAllowed('anchor_root_batches',
                Object.assign({}, batch, { body_json: bodyJson })), false, String(bodyJson));
    });
});

describe('HubDbSync anchored root mirror refuses leaves outside their anchored body @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('refuses a leaf whose row_json was tampered under its honest leaf_hash', async function () {
        const { batch, rows } = honestArchive();
        const { sync, writes } = makeSync(batch);
        const tampered = Object.assign({}, rows[0], { row_json: rows[0].row_json.replace('1.5', '9.5') });
        assert.strictEqual(await sync.applyRow('anchor_root_rows', tampered), false);
        assert.strictEqual(writes.length, 0);
    });

    it('refuses a self-consistent leaf that is not in the anchored body', async function () {
        const { batch, rows } = honestArchive();
        const { sync, writes } = makeSync(batch);
        const rowJson = JSON.stringify({ match_id: 'm1', amount: '1000000' });
        const fabricated = Object.assign({}, rows[0], { row_json: rowJson, leaf_hash: leafHex('matches', rowJson) });
        assert.strictEqual(await sync.applyRow('anchor_root_rows', fabricated), false);
        assert.strictEqual(writes.length, 0);
    });

    it('refuses an honest leaf served under the wrong or an out-of-range leaf_index', async function () {
        const { batch, rows } = honestArchive();
        const { sync } = makeSync(batch);
        for(const leafIndex of [1, rows.length, rows.length + 7, -1, 1.5, 'x', null])
            assert.strictEqual(await sync.anchoredRootRowAllowed('anchor_root_rows',
                Object.assign({}, rows[0], { leaf_index: leafIndex })), false, String(leafIndex));
    });

    it('refuses a leaf whose kind was relabelled', async function () {
        const { batch, rows } = honestArchive();
        const { sync } = makeSync(batch);
        const relabelled = Object.assign({}, rows[0], { kind: 'calls', leaf_hash: leafHex('calls', rows[0].row_json) });
        assert.strictEqual(await sync.anchoredRootRowAllowed('anchor_root_rows', relabelled), false);
    });

    it('refuses a leaf carrying a NUL byte, without throwing', async function () {
        const { batch, rows } = honestArchive();
        const { sync } = makeSync(batch);
        assert.strictEqual(await sync.anchoredRootRowAllowed('anchor_root_rows',
            Object.assign({}, rows[0], { row_json: rows[0].row_json + '\u0000' })), false);
    });

    it('refuses every leaf of a held batch whose stored body does not reproduce its root', async function () {
        const { batch, rows } = honestArchive();
        const held = Object.assign({}, batch, { body_json: JSON.stringify({ network: NETWORK, matches: [] }) });
        const { sync, writes } = makeSync(held);
        for(const row of rows)
            assert.strictEqual(await sync.applyRow('anchor_root_rows', row), false, 'leaf ' + row.leaf_index);
        assert.strictEqual(writes.length, 0);
    });
});
