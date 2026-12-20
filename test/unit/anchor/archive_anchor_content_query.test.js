'use strict';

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
 * test/unit/anchor/archive_anchor_content_query.test.js
 *
 * The CONTENT-ADDRESSED archive-anchor lookup behind the getarchiveanchor
 * federation read.
 *
 * It exists because the hub's archive publish path broadcasts the v1/v6 head and
 * its v2 chunks BEFORE it records the batch, so a crash in that window re-elects
 * the same match rows and re-spends DOGE on a duplicate archive. Nothing already
 * in this repo could answer "is this batch already on-chain": every archive read
 * is keyed on match_batch_seq, and the file's own comment says that column is not
 * unique, while the restart allocates a fresh one anyway.
 *
 * The regression-worthy logic is the request validation (the content terms are
 * REQUIRED, not optional narrowing), the author-scoped head pick, the chunk
 * completeness math, and the response mapping. The DB read itself is exercised on
 * regtest / integration, as for the sibling getanchoraction helpers.
 ********************************************************************/

const assert = require('assert');
const {
    ARCHIVE_ANCHOR_BY_CONTENT_SQL, ARCHIVE_ANCHOR_BY_ROOT_SQL,
    ARCHIVE_ANCHOR_ROW_LIMIT, ARCHIVE_CRC_RE,
    ARCHIVE_HEAD_VERSIONS, validateArchiveAnchorParams, validateArchiveRootParams, selectArchiveHeadRow,
    presentChunkIndexes, buildArchiveAnchorResponse
} = require('../../../src/actions/anchor/anchor_action_query');
const { archiveHeadPredicate } = require('../../../src/consensus/state_hash.js');

const CONFIG = { COIN: 'DOGE', NETWORK: 'regtest' };
const CRC    = 'deadbeef';

function head(over) {
    return Object.assign({
        action_index: 10, version: 1, chain: 'BTC', network: 'regtest', block_index: 500,
        checkpoint_seq: 100, snapshot_block: 90, match_batch_seq: 9, match_count: 4,
        batch_crc32: CRC, total_chunks: 3, block_index_doge: 700, status: 'valid',
        source: 'Dpub1', txid: 'AA'.repeat(32)
    }, over || {});
}

function ok(params) {
    return validateArchiveAnchorParams(Object.assign({
        chain: 'BTC', network: 'regtest', block_index: 500, checkpoint_seq: 100,
        batch_crc32: CRC, match_count: 4
    }, params || {}));
}

describe('archive-anchor content query: validateArchiveAnchorParams() @regression @tier1', function () {

    it('accepts a complete content key', function () {
        const v = ok();
        assert.strictEqual(v.ok, true);
        assert.strictEqual(v.block_index, 500);
        assert.strictEqual(v.checkpoint_seq, 100);
        assert.strictEqual(v.batch_crc32, CRC);
        assert.strictEqual(v.match_count, 4);
        assert.strictEqual(v.author, null);
    });

    // Without the content terms the question degenerates into "is this checkpoint
    // archived at all", which is true for a DIFFERENT batch under the same
    // checkpoint - and a publisher told that would drop its own unpublished matches.
    it('REQUIRES batch_crc32: it is part of the question, not a refinement of it', function () {
        assert.strictEqual(ok({ batch_crc32: undefined }).ok, false);
        assert.strictEqual(ok({ batch_crc32: null }).ok, false);
        assert.strictEqual(ok({ batch_crc32: '' }).ok, false);
    });

    it('REQUIRES match_count', function () {
        assert.strictEqual(ok({ match_count: undefined }).ok, false);
        assert.strictEqual(ok({ match_count: 'four' }).ok, false);
        assert.strictEqual(ok({ match_count: -1 }).ok, false);
    });

    it('rejects a malformed crc and normalizes case (anchor.js stores it lowercase)', function () {
        assert.strictEqual(ok({ batch_crc32: 'zzzzzzzz' }).ok, false);
        assert.strictEqual(ok({ batch_crc32: 'dead' }).ok, false);
        assert.strictEqual(ok({ batch_crc32: 'DEADBEEF' }).batch_crc32, CRC);
        assert.ok(ARCHIVE_CRC_RE.test('00000000'));
    });

    it('refuses chain, network and author wider than their columns and accepts the widths', function () {
        assert.strictEqual(ok({ chain: 'C'.repeat(10), network: 'n'.repeat(20), author: 'a'.repeat(120) }).ok, true);
        for (const over of [{ chain: 'C'.repeat(11) }, { network: 'n'.repeat(21) }])
            assert.deepStrictEqual(ok(over), { ok: false, error: 'chain and network are required strings' });
        assert.deepStrictEqual(ok({ author: 'a'.repeat(121) }), { ok: false, error: 'author must be a string address' });
        assert.deepStrictEqual(validateArchiveAnchorParams({ author: 'a'.repeat(121) }),
            { ok: false, error: 'author must be a string address' });
        assert.strictEqual(validateArchiveAnchorParams({ author: 'a'.repeat(120) }).author_only, true);
    });

    it('rejects a missing / non-integer checkpoint identity', function () {
        assert.strictEqual(ok({ chain: '' }).ok, false);
        assert.strictEqual(ok({ network: null }).ok, false);
        assert.strictEqual(ok({ block_index: -1 }).ok, false);
        assert.strictEqual(ok({ checkpoint_seq: 1.5 }).ok, false);
    });

    it('rejects coercible and unsafe integer content keys', function () {
        const invalid = [true, false, '', [], [5], null, '1e3', '0x10', '01', ' 1', 9007199254740994];
        for (const field of ['block_index', 'checkpoint_seq', 'match_count']) {
            for (const value of invalid)
                assert.strictEqual(ok({ [field]: value }).ok, false,
                    field + ' accepted ' + JSON.stringify(value));
        }
    });

    it('accepts canonical integer content keys through the safe-integer boundary', function () {
        for (const field of ['block_index', 'checkpoint_seq', 'match_count']) {
            for (const value of [0, '0', '850000', Number.MAX_SAFE_INTEGER])
                assert.strictEqual(ok({ [field]: value }).ok, true,
                    field + ' rejected ' + String(value));
        }
    });

    it('carries an optional author through, and rejects a non-string one', function () {
        assert.strictEqual(ok({ author: 'Dpub1' }).author, 'Dpub1');
        assert.strictEqual(ok({ author: '' }).author, null);
        assert.strictEqual(ok({ author: 42 }).ok, false);
    });
});

describe('archive-anchor content query: ARCHIVE_ANCHOR_BY_CONTENT_SQL @regression @tier1', function () {

    it('keys on the checkpoint identity AND the content commitment', function () {
        for (const term of ['k.chain = ?', 'k.network = ?', 'k.block_index = ?',
                            'k.checkpoint_seq = ?', 'k.batch_crc32 = ?', 'k.match_count = ?'])
            assert.ok(ARCHIVE_ANCHOR_BY_CONTENT_SQL.includes(term), 'missing predicate: ' + term);
    });

    // The whole point: the seq is what a restart loses, so it must not be in the key.
    it('does NOT filter on match_batch_seq', function () {
        assert.ok(!/WHERE[\s\S]*match_batch_seq\s*=/.test(ARCHIVE_ANCHOR_BY_CONTENT_SQL),
            'a seq predicate would reintroduce exactly the identity the restart cannot preserve');
    });

    it('selects the seq the batch landed under, so a resuming publisher can address its chunk slots', function () {
        assert.ok(/a\.match_batch_seq/.test(ARCHIVE_ANCHOR_BY_CONTENT_SQL));
    });

    it('uses the shared archive-head row predicate (a v2 chunk carries no checkpoint identity)', function () {
        assert.deepStrictEqual(ARCHIVE_HEAD_VERSIONS, [1]);
        assert.ok(ARCHIVE_ANCHOR_BY_CONTENT_SQL.includes(archiveHeadPredicate('a')));
        assert.ok(ARCHIVE_ANCHOR_BY_CONTENT_SQL.includes('FROM anchor_actions k'));
        assert.ok(ARCHIVE_ANCHOR_BY_CONTENT_SQL.includes('a.action_index = k.action_index'));
        assert.ok(ARCHIVE_ANCHOR_BY_CONTENT_SQL.includes('a.chain IS NULL'));
        assert.ok(/SELECT[\s\S]*k\.chain[\s\S]*a\.match_batch_seq/.test(ARCHIVE_ANCHOR_BY_CONTENT_SQL));
        assert.ok(!/a\.version\s+IN\s*\(/.test(ARCHIVE_ANCHOR_BY_CONTENT_SQL),
            'the archive-head predicate must classify folded rows by attributes');
    });

    it('is bounded and picks the EARLIEST head, the same canonical rule the other head picks use', function () {
        assert.ok(ARCHIVE_ANCHOR_BY_CONTENT_SQL.includes('ORDER BY a.action_index ASC'));
        assert.ok(ARCHIVE_ANCHOR_BY_CONTENT_SQL.includes('LIMIT ' + ARCHIVE_ANCHOR_ROW_LIMIT));
    });

    // A row whose author or transaction linkage is missing must still come back, because
    // a vanished row reads to the hub as "definitively absent" and licenses a second spend.
    it('LEFT JOINs the author and txid linkage', function () {
        assert.ok(/LEFT JOIN\s+actions/.test(ARCHIVE_ANCHOR_BY_CONTENT_SQL));
        assert.ok(/LEFT JOIN\s+index_addresses/.test(ARCHIVE_ANCHOR_BY_CONTENT_SQL));
        assert.ok(/LEFT JOIN\s+transactions/.test(ARCHIVE_ANCHOR_BY_CONTENT_SQL));
        assert.ok(/LEFT JOIN\s+index_transactions/.test(ARCHIVE_ANCHOR_BY_CONTENT_SQL));
    });

    it('does not filter on status (mirrored and unmirrored nodes store the same head differently)', function () {
        assert.ok(!/s\.status\s*(=|NOT LIKE|IN)/.test(ARCHIVE_ANCHOR_BY_CONTENT_SQL));
        assert.ok(ARCHIVE_ANCHOR_BY_CONTENT_SQL.includes('s.status'), 'status is still RETURNED for the caller');
    });
});

describe('archive-anchor root query @regression @tier1', function () {
    const ROOT = 'ab'.repeat(32);

    it('validates the root content key without case normalization', function () {
        const base = {
            chain: 'BTC', network: 'regtest', block_index: 500,
            checkpoint_seq: 100, row_root: ROOT, row_count: 10
        };
        assert.strictEqual(validateArchiveRootParams(base).ok, true);
        assert.strictEqual(validateArchiveRootParams({ ...base, row_root: ROOT.toUpperCase() }).ok, false);
        assert.strictEqual(validateArchiveRootParams({ ...base, row_count: 0 }).ok, false);
    });

    it('keys the root lookup on checkpoint identity, root and count', function () {
        for(const term of ['k.chain = ?', 'k.network = ?', 'k.block_index = ?',
            'k.checkpoint_seq = ?', 'k.row_root = ?', 'k.row_count = ?'])
            assert.ok(ARCHIVE_ANCHOR_BY_ROOT_SQL.includes(term), 'missing predicate: ' + term);
        assert.ok(!/WHERE[\s\S]*match_batch_seq\s*=/.test(ARCHIVE_ANCHOR_BY_ROOT_SQL));
    });

    it('reports a root head complete without chunk reads', function () {
        const res = buildArchiveAnchorResponse(CONFIG, 705, head({
            version: 3, row_root: ROOT, row_count: 10,
            batch_crc32: null, total_chunks: null
        }), [{ chunk_index: 1 }]);
        assert.deepStrictEqual(res.chunks_present, []);
        assert.strictEqual(res.chunks_complete, true);
        assert.strictEqual(res.row_root, ROOT);
        assert.strictEqual(res.row_count, 10);
    });
});

describe('archive-anchor content query: selectArchiveHeadRow() @regression @tier1', function () {

    it('with no author, the EARLIEST row wins (rows arrive action_index ASC)', function () {
        const rows = [head({ action_index: 10 }), head({ action_index: 20 })];
        assert.strictEqual(selectArchiveHeadRow(rows, {}).action_index, 10);
    });

    // Unscoped, anyone who copied our mined head onto the chain answers "already
    // published" for a batch whose CHUNKS they never sent, and the real publisher then
    // skips its own head and strands the archive.
    it('an author filter narrows to that publishers own head', function () {
        const rows = [head({ action_index: 10, source: 'Dsquatter' }),
                      head({ action_index: 20, source: 'Dpub1' })];
        assert.strictEqual(selectArchiveHeadRow(rows, { author: 'Dpub1' }).action_index, 20);
    });

    it('a head with an unresolvable author is skipped (fail closed)', function () {
        const rows = [head({ source: null })];
        assert.strictEqual(selectArchiveHeadRow(rows, { author: 'Dpub1' }), null);
    });

    it('address comparison is exact, never case-folded', function () {
        const rows = [head({ source: 'DPUB1' })];
        assert.strictEqual(selectArchiveHeadRow(rows, { author: 'Dpub1' }), null);
    });

    it('returns null on an empty / absent row set', function () {
        assert.strictEqual(selectArchiveHeadRow([], {}), null);
        assert.strictEqual(selectArchiveHeadRow(null, {}), null);
    });
});

describe('archive-anchor content query: chunk presence @regression @tier1', function () {

    it('chunk 0 rides in the head, so it is present whenever the head is', function () {
        assert.deepStrictEqual(presentChunkIndexes(head(), []), [0]);
    });

    it('reports the continuation indexes on-chain, sorted and deduped', function () {
        const chunks = [{ chunk_index: 2 }, { chunk_index: 1 }, { chunk_index: 2 }];
        assert.deepStrictEqual(presentChunkIndexes(head(), chunks), [0, 1, 2]);
    });

    it('a complete batch reports chunks_complete', function () {
        const res = buildArchiveAnchorResponse(CONFIG, 705, head(), [{ chunk_index: 1 }, { chunk_index: 2 }]);
        assert.deepStrictEqual(res.chunks_present, [0, 1, 2]);
        assert.strictEqual(res.chunks_complete, true);
    });

    it('a partial batch does NOT report complete', function () {
        const res = buildArchiveAnchorResponse(CONFIG, 705, head(), [{ chunk_index: 1 }]);
        assert.deepStrictEqual(res.chunks_present, [0, 1]);
        assert.strictEqual(res.chunks_complete, false);
    });

    it('a gap in the middle is not complete even when the count adds up', function () {
        const res = buildArchiveAnchorResponse(CONFIG, 705, head({ total_chunks: 3 }),
            [{ chunk_index: 3 }, { chunk_index: 4 }]);
        assert.strictEqual(res.chunks_complete, false);
    });

    it('a malformed total_chunks can never be complete', function () {
        assert.strictEqual(buildArchiveAnchorResponse(CONFIG, 705, head({ total_chunks: null }), []).chunks_complete, false);
        assert.strictEqual(buildArchiveAnchorResponse(CONFIG, 705, head({ total_chunks: 0 }), []).chunks_complete, false);
    });

    it('a stray chunk at or above total_chunks neither counts as present nor blocks completeness', function () {
        const rows = [{ chunk_index: 1 }, { chunk_index: 2 }, { chunk_index: 5 }];
        assert.deepStrictEqual(presentChunkIndexes(head(), rows), [0, 1, 2]);
        const res = buildArchiveAnchorResponse(CONFIG, 705, head(), rows);
        assert.deepStrictEqual(res.chunks_present, [0, 1, 2]);
        assert.strictEqual(res.chunks_complete, true);
    });

    it('a stray chunk does not make a missing in-range index look covered', function () {
        const res = buildArchiveAnchorResponse(CONFIG, 705, head({ total_chunks: 4 }),
            [{ chunk_index: 1 }, { chunk_index: 3 }, { chunk_index: 9 }]);
        assert.deepStrictEqual(res.chunks_present, [0, 1, 3]);
        assert.strictEqual(res.chunks_complete, false);
    });

    it('a one-chunk batch is complete with the head alone, stray rows or not', function () {
        const bare = buildArchiveAnchorResponse(CONFIG, 705, head({ total_chunks: 1 }), []);
        assert.strictEqual(bare.chunks_complete, true);
        const stray = buildArchiveAnchorResponse(CONFIG, 705, head({ total_chunks: 1 }), [{ chunk_index: 2 }]);
        assert.deepStrictEqual(stray.chunks_present, [0]);
        assert.strictEqual(stray.chunks_complete, true);
    });

    it('chunks_complete follows archiveChunkCoverage with the geometry rule at the head height', function () {
        const { archiveChunkCoverage, archiveOrphanGeometryActive } =
            require('../../../src/actions/anchor/anchor_action_query/archive_query.js');
        const rows = [{ chunk_index: 1, total_chunks: 3 }, { chunk_index: 2, total_chunks: 7 }];
        for (const net of ['regtest', 'mainnet']) {
            const config = { COIN: 'DOGE', NETWORK: net };
            const ignore = archiveOrphanGeometryActive(config, 700);
            const want = archiveChunkCoverage(rows, 3, ignore) !== null;
            const res = buildArchiveAnchorResponse(config, 705, head(), rows);
            assert.strictEqual(res.chunks_complete, want, net);
        }
    });
});

describe('archive-anchor content query: buildArchiveAnchorResponse() @regression @tier1', function () {

    it('maps an absent head to a definitive negative', function () {
        const res = buildArchiveAnchorResponse(CONFIG, 705, null, []);
        assert.strictEqual(res.exists, false);
        assert.strictEqual(res.confirmations, 0);
        assert.deepStrictEqual(res.chunks_present, []);
        assert.strictEqual(res.chunks_complete, false);
        assert.strictEqual(res.coin, 'DOGE');
    });

    it('returns the landed seq, the content key, the status and a lowercase txid', function () {
        const res = buildArchiveAnchorResponse(CONFIG, 705, head(), []);
        assert.strictEqual(res.exists, true);
        assert.strictEqual(res.match_batch_seq, 9);
        assert.strictEqual(res.match_count, 4);
        assert.strictEqual(res.batch_crc32, CRC);
        assert.strictEqual(res.status, 'valid');
        assert.strictEqual(res.version, 1);
        assert.strictEqual(res.author, 'Dpub1');
        assert.strictEqual(res.txid, 'aa'.repeat(32));
        assert.strictEqual(res.checkpoint_seq, 100);
    });

    it('computes DOGE-relative depth exactly as the checkpoint read does', function () {
        assert.strictEqual(buildArchiveAnchorResponse(CONFIG, 705, head(), []).confirmations, 6);
        // A row deeper than tip (rolled back) or a non-finite tip reports 0 rather than
        // a negative depth a caller might read as confirmed.
        assert.strictEqual(buildArchiveAnchorResponse(CONFIG, 699, head(), []).confirmations, 0);
        assert.strictEqual(buildArchiveAnchorResponse(CONFIG, null, head(), []).confirmations, 0);
    });

    it('echoes the head row\'s own version rather than assuming one', function () {
        // The response reports whatever archive-head version the row carries, so a future
        // archive version joining ARCHIVE_HEAD_VERSIONS answers this question unchanged.
        for (const version of ARCHIVE_HEAD_VERSIONS.concat([9]))
            assert.strictEqual(buildArchiveAnchorResponse(CONFIG, 705, head({ version }), []).version, version);
    });

    it('a missing txid linkage surfaces as null rather than removing the row', function () {
        const res = buildArchiveAnchorResponse(CONFIG, 705, head({ txid: null, source: null }), []);
        assert.strictEqual(res.exists, true);
        assert.strictEqual(res.txid, null);
        assert.strictEqual(res.author, null);
    });
});
