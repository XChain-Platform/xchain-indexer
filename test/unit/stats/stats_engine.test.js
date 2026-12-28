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
 *********************************************************************/

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sinon = require('sinon');

const { makeMigrationDb } = require('../../helpers/sqlMigrationDb');
const decimal = require('../../../src/stats/decimal.js');
const store = require('../../../src/stats/store.js');
const engine = require('../../../src/stats/engine.js');
const Database = require('../../../src/db');

const STATS_DIR = path.join(__dirname, '../../../src/stats');

function statsJavaScriptFiles(root, directory = root){
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const entryPath = path.join(directory, entry.name);
        if(entry.isDirectory()) return statsJavaScriptFiles(root, entryPath);
        return entry.isFile() && entry.name.endsWith('.js') ? [entryPath] : [];
    }).sort();
}

function statsHostNeutralityViolations(root){
    const violations = [];
    for(const filePath of statsJavaScriptFiles(root)){
        const file = path.relative(root, filePath);
        const source = fs.readFileSync(filePath, 'utf8');
        if(/\.doQuery\s*\(/.test(source)) violations.push(file + ' uses non-strict database access');
        for(const match of source.matchAll(/require\((['"])([^'"]+)\1\)/g)){
            const request = match[2];
            if(!request.startsWith('.')){
                if(!['fs', 'path'].includes(request)) violations.push(file + ' requires host module ' + request);
                continue;
            }
            const resolved = path.resolve(path.dirname(filePath), request);
            if(resolved !== root && !resolved.startsWith(root + path.sep))
                violations.push(file + ' requires outside src/stats: ' + request);
        }
    }
    return violations;
}

function makeStatsDb(){
    const sql = makeMigrationDb(['stats_counts.sql', 'stats_members.sql']);
    let statements = 0;
    const db = Object.create(Database.prototype);
    db.config = { COIN: 'BTC', NETWORK: 'regtest' };
    db.util = { logError(){} };
    db.doQueryStrict = async function(text, args){
        statements += 1;
        const statement = sql.db.prepare(text);
        if(/^\s*(SELECT|WITH)\b/i.test(text))
            return statement.all(...(args || [])).map(row => Object.assign({}, row));
        statement.run(...(args || []));
        return [];
    };
    return { db, sql, statements: () => statements, reset: () => { statements = 0; } };
}

function countRows(venue, scope){
    return venue.sql.rows('SELECT bucket, value, last_index FROM stats_counts WHERE scope=? ORDER BY bucket', [scope]);
}

function seedMeta(venue, family, cursor, ready){
    venue.sql.insert('stats_counts', {
        scope: 'meta', bucket: family + '.cursor', value: cursor,
        last_index: 0, updated_block: 0
    });
    if(ready) venue.sql.insert('stats_counts', {
        scope: 'meta', bucket: family + '.ready', value: 1,
        last_index: 0, updated_block: 0
    });
}

describe('shared stats decimal and store @regression @tier1', function(){
    it('normalizes exponent notation and performs exact 18-place arithmetic', function(){
        assert.strictEqual(decimal.toFixed18('1e+21'), '1000000000000000000000.000000000000000000');
        assert.strictEqual(decimal.add('0.1', '0.2'), '0.300000000000000000');
        assert.strictEqual(decimal.sub('1', '1.000000000000000001'), '-0.000000000000000001');
        assert.strictEqual(decimal.cmp('999999999999999999.9', '999999999999999999.8'), 1);
        assert.strictEqual(decimal.isPositive('-0'), false);
        assert.throws(() => decimal.toFixed18('0.0000000000000000001'), /more than 18 places/);
        assert.strictEqual(decimal.quantize18('1.123456789012345678'), '1.123456789012345678');
        assert.strictEqual(decimal.quantize18('0.0000000000000000004999'), '0.000000000000000000');
        assert.strictEqual(decimal.quantize18('0.0000000000000000005'), '0.000000000000000001');
        assert.strictEqual(decimal.quantize18('-0.0000000000000000005'), '-0.000000000000000001');
    });

    it('moves member counts both ways and sums weighted buckets exactly', async function(){
        const venue = makeStatsDb();
        await store.applyMembers(venue.db, 'members', {
            1: { state: 'old', buckets: 'grouped:all\nweighted:x=0.1' },
            2: { state: 'old', buckets: 'grouped:all\nweighted:x=0.2' }
        }, 10);
        assert.deepStrictEqual(countRows(venue, 'grouped').map(row => [row.bucket, String(row.value)]), [['all', '2']]);
        assert.strictEqual(decimal.toFixed18(countRows(venue, 'weighted')[0].value), '0.300000000000000000');

        await store.applyMembers(venue.db, 'members', {
            1: { state: 'new', buckets: 'grouped:other\nweighted:x=0.4' },
            2: null
        }, 11);
        assert.deepStrictEqual(countRows(venue, 'grouped').map(row => [row.bucket, String(row.value)]), [['other', '1']]);
        assert.strictEqual(decimal.toFixed18(countRows(venue, 'weighted')[0].value), '0.400000000000000000');
        assert.deepStrictEqual(venue.sql.rows('SELECT entity_id, state FROM stats_members ORDER BY entity_id'),
            [{ entity_id: 1, state: 'new' }]);
        venue.sql.close();
    });

    it('drops zero buckets and reports created and removed buckets', async function(){
        const venue = makeStatsDb();
        const first = await store.addCounts(venue.db, 'counter', [
            { bucket: 'a', value: '2', lastIndex: 5 },
            { bucket: 'b', value: '1', lastIndex: 4 }
        ], 5);
        assert.deepStrictEqual(first, { created: 2, removed: 0 });
        const second = await store.addCounts(venue.db, 'counter', [
            { bucket: 'a', value: '-2', lastIndex: 3 },
            { bucket: 'c', value: '4', lastIndex: 6 }
        ], 6);
        assert.deepStrictEqual(second, { created: 1, removed: 1 });
        assert.deepStrictEqual(countRows(venue, 'counter').map(row => row.bucket), ['b', 'c']);
        venue.sql.close();
    });
});

describe('shared stats engine @regression @tier1', function(){
    afterEach(function(){
        sinon.restore();
        Database.statsFamiliesOverride = null;
        delete process.env.XCHAIN_STATS_BACKFILL_MS;
        delete process.env.XCHAIN_STATS_BACKFILL_BATCH;
    });

    it('reads backfill controls through literal environment names', function(){
        const source = fs.readFileSync(path.join(STATS_DIR, 'engine.js'), 'utf8');
        assert.match(source, /process\.env\.XCHAIN_STATS_BACKFILL_MS/);
        assert.match(source, /process\.env\.XCHAIN_STATS_BACKFILL_BATCH/);
        assert.doesNotMatch(source, /process\.env\s*\[/);
    });

    it('routes the Database mixin through configured host context and the family override', async function(){
        const venue = makeStatsDb();
        const apply = sinon.spy(async function(){});
        Database.statsFamiliesOverride = [{
            name: 'configured', mode: 'recompute', tables: [], scopes: [],
            collect: sinon.stub().resolves([]), apply
        }];
        await venue.db.refreshStatsFamily('configured', [7, 8], 99);
        assert.deepStrictEqual(apply.firstCall.args[1], [7, 8]);
        assert.strictEqual(apply.firstCall.args[2].coin, 'BTC');
        assert.strictEqual(apply.firstCall.args[2].network, 'regtest');
        assert.strictEqual(apply.firstCall.args[2].asOfBlock, 99);
        venue.sql.close();
    });

    it('finishes a delta backfill in one block when the time budget is unlimited', async function(){
        const venue = makeStatsDb();
        const cursors = [];
        const applied = [];
        const family = {
            name: 'delta', mode: 'delta', scopes: ['delta_count'], tables: ['source'],
            async collect(db, from, to, ctx){
                cursors.push(ctx.cursor);
                return [1, 2, 3, 4].filter(value => ctx.cursor == null || value <= Number(ctx.cursor));
            },
            async apply(db, keys, ctx){ applied.push({ keys, backfill: Boolean(ctx.backfill) }); },
            async backfillBatch(db, cursor){
                return String(cursor) === '0' ? { keys: [1, 2], nextCursor: 2, done: false } :
                    { keys: [3, 4], nextCursor: 4, done: true };
            }
        };
        process.env.XCHAIN_STATS_BACKFILL_MS = '0';
        await engine.refreshForBlock(venue.db, 10, { families: [family] });
        const ready = await engine.readiness(venue.db, { families: [family] });
        assert.deepStrictEqual(ready.delta, { ready: true, cursor: '4', mode: 'delta' });
        assert.deepStrictEqual(cursors, ['0']);
        assert.deepStrictEqual(applied[0], { keys: [], backfill: false });
        assert.deepStrictEqual(applied.slice(1), [
            { keys: [1, 2], backfill: true },
            { keys: [3, 4], backfill: true }
        ]);
        venue.sql.close();
    });

    it('stops a delta backfill early when its positive time budget expires', async function(){
        const venue = makeStatsDb();
        const backfillBatch = sinon.stub();
        backfillBatch.onFirstCall().resolves({ keys: [1, 2], nextCursor: 2, done: false });
        backfillBatch.onSecondCall().resolves({ keys: [3, 4], nextCursor: 4, done: true });
        const family = {
            name: 'delta', mode: 'delta', scopes: ['delta_count'], tables: ['source'],
            collect: sinon.stub().resolves([]),
            apply: sinon.stub().resolves(),
            backfillBatch
        };
        const now = sinon.stub(Date, 'now');
        now.onFirstCall().returns(100);
        now.onSecondCall().returns(100);
        now.onThirdCall().returns(102);
        process.env.XCHAIN_STATS_BACKFILL_MS = '1';
        await engine.refreshForBlock(venue.db, 10, { families: [family] });
        const ready = await engine.readiness(venue.db, { families: [family] });
        assert.deepStrictEqual(ready.delta, { ready: false, cursor: '2', mode: 'delta' });
        assert.strictEqual(backfillBatch.callCount, 1);
        venue.sql.close();
    });

    it('logs and resets a throwing family, continues, and rethrows deadlocks', async function(){
        const venue = makeStatsDb();
        venue.sql.insert('stats_counts', {
            scope: 'broken_scope', bucket: 'old', value: 1, last_index: 1, updated_block: 1
        });
        const log = sinon.spy();
        const good = {
            name: 'good', mode: 'recompute', scopes: ['good_scope'],
            collect: sinon.stub().resolves([]), apply: sinon.stub().resolves(), backfillBatch: sinon.stub().resolves({ done: true })
        };
        const broken = {
            name: 'broken', mode: 'recompute', scopes: ['broken_scope'],
            collect: sinon.stub().rejects(new Error('bad family')), apply: sinon.stub().resolves()
        };
        await engine.refreshForBlock(venue.db, 20, { families: [good, broken], log });
        assert.strictEqual(log.callCount, 1);
        assert.match(log.firstCall.args[0], /broken.*20/);
        assert.strictEqual(good.apply.callCount, 1, 'the next family still applied its live keys');
        assert.deepStrictEqual(countRows(venue, 'broken_scope'), []);

        const deadlock = Object.assign(new Error('deadlock'), { errno: 1213 });
        broken.collect.rejects(deadlock);
        await assert.rejects(engine.refreshForBlock(venue.db, 21, { families: [broken], log }), error => error === deadlock);
        venue.sql.close();
    });

    it('keeps refresh statement count constant from 3 keys to 300 keys', async function(){
        async function measured(size){
            const venue = makeStatsDb();
            seedMeta(venue, 'bulk', 0, true);
            const family = {
                name: 'bulk', mode: 'recompute', scopes: ['bulk'],
                async collect(){ return Array.from({ length: size }, (_, index) => index + 1); },
                async apply(db, keys, ctx){
                    await store.setCounts(db, 'bulk', keys.map(key => ({
                        bucket: String(key), value: '1', lastIndex: key
                    })), ctx.asOfBlock);
                }
            };
            venue.reset();
            await engine.refreshForBlock(venue.db, 30, { families: [family] });
            const statements = venue.statements();
            venue.sql.close();
            return statements;
        }
        assert.strictEqual(await measured(3), await measured(300));
    });

    it('skips an already-applied delta window and reverses only delta families on rollback', async function(){
        const venue = makeStatsDb();
        seedMeta(venue, 'delta', 50, true);
        seedMeta(venue, 'recompute', 50, true);
        venue.sql.insert('stats_counts', {
            scope: 'meta', bucket: 'applied_block', value: 10, last_index: 10, updated_block: 10
        });
        const calls = [];
        function family(name, mode){
            return {
                name, mode, scopes: [], tables: [],
                async collect(db, from, to){ calls.push(['collect', name, String(from), String(to)]); return [name]; },
                async apply(db, keys, ctx){ calls.push(['apply', name, ctx.direction, ctx.asOfBlock]); }
            };
        }
        const families = [family('delta', 'delta'), family('recompute', 'recompute')];
        await engine.refreshRange(venue.db, 10, 12, { families });
        assert.deepStrictEqual(calls.slice(0, 4), [
            ['collect', 'delta', '11', '12'], ['apply', 'delta', 1, 12],
            ['collect', 'recompute', '10', '12'], ['apply', 'recompute', 1, 12]
        ]);
        calls.length = 0;
        const collected = await engine.collectRange(venue.db, 11, 12, { families });
        await engine.applyRollback(venue.db, collected, 10, { families });
        assert.deepStrictEqual(calls.filter(call => call[0] === 'apply'), [
            ['apply', 'delta', -1, 10], ['apply', 'recompute', 1, 10]
        ]);
        venue.sql.close();
    });

    it('keeps shared stats modules host-neutral and strict-query only', function(){
        const files = statsJavaScriptFiles(STATS_DIR);
        assert.ok(files.length >= 4);
        assert.deepStrictEqual(statsHostNeutralityViolations(STATS_DIR), []);
    });

    it('flags a forbidden require in a nested stats family', function(){
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-host-neutrality-'));
        try {
            const families = path.join(root, 'families');
            fs.mkdirSync(families);
            fs.writeFileSync(path.join(root, 'safe.js'), "'use strict';\n");
            fs.writeFileSync(path.join(families, 'forbidden.js'), "require('../../db');\n");
            assert.deepStrictEqual(statsHostNeutralityViolations(root), [
                'families/forbidden.js requires outside src/stats: ../../db'
            ]);
        }
        finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
