'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const assert = require('assert');
const zlib = require('zlib');
const AnchorRecovery = require('../../../bin/recovery.js');
const { ArchiveRowSource, rowSourceArgs } =
    require('../../../bin/recovery/row_source.js');
const M = require('../../../src/consensus/merkle.js');
const { buildBatch, rawMatch, makeKeypair, CP } =
    require('../../fixtures/anchor-archive.js');
const { memDb, util } = require('../../helpers/recovery_stubs.js');

function form2Fixture(){
    const oracle = [makeKeypair(), makeKeypair(), makeKeypair(), makeKeypair()];
    const cross = [makeKeypair(), makeKeypair(), makeKeypair(), makeKeypair()];
    const built = buildBatch(7, [rawMatch('rooted-match')], oracle, cross);
    const json = zlib.gunzipSync(Buffer.from(built.v1.archive_b64, 'base64url')).toString('utf8');
    const body = JSON.parse(json);
    const records = [];
    for(const kind of M.ARCHIVE_ROW_KINDS){
        for(const row of (body[kind] || [])) records.push({
            kind, leaf_index: records.length, row_key: JSON.stringify([String(records.length)]),
            leaf_hash: '0'.repeat(64), row_json: JSON.stringify(row)
        });
    }
    const head = Object.assign({}, built.v1, {
        version: 3, chain: null, row_count: records.length,
        row_root: M.archiveRowRoot(body)
    });
    const wrapper = Object.assign({}, CP, {
        version: 3, section_index: 0,
        validator_signatures: head.validator_signatures
    });
    return { head, wrapper, records };
}

// The hub rows route reply: the batch identity beside one page of rows and the
// leaf index to resume after, or null on the last page.
function hubReply(fixture, records, next){
    return { network: fixture.head.network, row_root: fixture.head.row_root,
        row_count: fixture.head.row_count, match_count: fixture.head.match_count,
        status: 'anchored', rows: records, next_after: next };
}

async function verifyWith(records, fixture){
    const source = new ArchiveRowSource(['http://rows.test/anchor/rows'], {
        fetchJson: async () => hubReply(fixture, records, null)
    });
    const recovery = new AnchorRecovery(memDb([], []), {
        rowSource: source, log: () => {}, util
    });
    recovery.foldWrapperSection = async () => fixture.wrapper;
    recovery.quorumVerified = () => true;
    return await recovery.verifyBatch(fixture.head);
}

describe('AnchorRecovery form-2 row source @regression @tier1', function () {
    require('../../helpers/indexer_env.js').useIndexerEnv('DOGE', 'regtest');

    it('recovers a form-2 body from a stub source and runs existing row checks', async function () {
        const fixture = form2Fixture();
        const body = await verifyWith(fixture.records, fixture);
        assert.strictEqual(body.matches.length, 1);
        assert.strictEqual(body.matches[0].match_id, 'rooted-match');
    });

    it('rejects a tampered row and a short body', async function () {
        const fixture = form2Fixture();
        const tampered = fixture.records.map(row => Object.assign({}, row));
        const changed = JSON.parse(tampered[0].row_json);
        changed.match_id = 'tampered';
        tampered[0].row_json = JSON.stringify(changed);
        await assert.rejects(verifyWith(tampered, fixture), /ROW_ROOT mismatch/);
        await assert.rejects(verifyWith(fixture.records.slice(0, -1), fixture), /short body/);
    });

    it('fails loudly without a source and parses repeated source flags in order', async function () {
        const fixture = form2Fixture();
        const source = new ArchiveRowSource([]);
        await assert.rejects(source.fetchBody(fixture.head),
            /rows unavailable: no --row-source configured/);
        const report = await new AnchorRecovery(memDb([fixture.head], []), {
            rowSource: source, dryRun: true, log: () => {}, util
        }).run();
        assert.strictEqual(report.failed.length, 1);
        assert.match(report.failed[0].reason, /rows unavailable/);
        assert.deepStrictEqual(rowSourceArgs([
            '--row-source', 'http://first/anchor/rows',
            '--dry-run', '--row-source', 'http://second/anchor/rows'
        ]), ['http://first/anchor/rows', 'http://second/anchor/rows']);
    });

    it('tries repeated sources in operator order', async function () {
        const fixture = form2Fixture();
        const tried = [];
        const source = new ArchiveRowSource([
            'http://first.test/anchor/rows', 'http://second.test/anchor/rows'
        ], {
            fetchJson: async url => {
                tried.push(url.hostname);
                if(url.hostname === 'first.test') throw new Error('unavailable');
                return hubReply(fixture, fixture.records, null);
            }
        });
        const fetched = await source.fetchBody(fixture.head);
        assert.strictEqual(fetched.body.matches.length, 1);
        assert.deepStrictEqual(tried, ['first.test', 'second.test']);
    });

    it('pages a body larger than one reply with after and next_after', async function () {
        const fixture = form2Fixture();
        const urls = [];
        const source = new ArchiveRowSource(['http://rows.test/anchor/rows'], {
            fetchJson: async url => {
                urls.push(url);
                const after = url.searchParams.has('after') ? Number(url.searchParams.get('after')) : -1;
                const page = fixture.records.filter(row => row.leaf_index > after).slice(0, 1);
                const last = page[page.length - 1].leaf_index;
                return hubReply(fixture, page, last < fixture.records.length - 1 ? last : null);
            }
        });
        const fetched = await source.fetchBody(fixture.head);
        assert.strictEqual(M.archiveRowRoot(fetched.body), fixture.head.row_root);
        assert.strictEqual(urls.length, fixture.records.length);
        assert.strictEqual(urls[0].searchParams.has('after'), false);
        assert.strictEqual(urls[1].searchParams.get('after'), '0');
        assert.strictEqual(urls[0].pathname,
            '/anchor/rows/' + fixture.head.network + '/' + fixture.head.row_root);
    });

    it('refuses a reply for another batch and a cursor that does not advance', async function () {
        const fixture = form2Fixture();
        const other = new ArchiveRowSource(['http://rows.test/anchor/rows'], {
            fetchJson: async () => Object.assign(hubReply(fixture, fixture.records, null),
                { row_root: 'ab'.repeat(32) })
        });
        await assert.rejects(other.fetchBody(fixture.head), /another row root/);
        const stuck = new ArchiveRowSource(['http://rows.test/anchor/rows'], {
            fetchJson: async () => hubReply(fixture, fixture.records.slice(0, 1), 0)
        });
        await assert.rejects(stuck.fetchBody(fixture.head), /does not advance/);
    });
});
