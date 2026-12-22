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
const sinon = require('sinon');
const { makeMigrationDb } = require('../../helpers/sqlMigrationDb');
const Database = require('../../../src/db');
const engine = require('../../../src/stats/engine.js');
const store = require('../../../src/stats/store.js');

function makeStatsDb(){
    const sql = makeMigrationDb(['stats_counts.sql', 'stats_members.sql']);
    const db = Object.create(Database.prototype);
    db.config = { COIN: 'BTC', NETWORK: 'regtest' };
    db.util = { logError(){} };
    db.doQueryStrict = async function(text, args){
        const statement = sql.db.prepare(text);
        if(/^\s*(SELECT|WITH)\b/i.test(text))
            return statement.all(...(args || [])).map(row => Object.assign({}, row));
        statement.run(...(args || []));
        return [];
    };
    return { db, sql };
}

function seedMeta(venue, family, cursor, ready){
    venue.sql.insert('stats_counts', {
        scope: 'meta', bucket: family + '.cursor', value: cursor,
        last_index: 0, updated_block: 0
    });
    venue.sql.insert('stats_counts', {
        scope: 'meta', bucket: family + '.ready', value: ready ? 1 : 0,
        last_index: 0, updated_block: 0
    });
}

function countValue(venue, scope, bucket){
    const rows = venue.sql.rows('SELECT value FROM stats_counts WHERE scope=? AND bucket=?', [scope, bucket]);
    return rows.length === 0 ? 0 : Number(rows[0].value);
}

// Source rows are action indexes; row n sits in block n + 10. Named for the family that owns total/tokens.
function deltaFamily(source){
    return {
        name: 'token', mode: 'delta', scopes: ['total'], tables: [],
        async collect(db, from, to, ctx){
            return source.filter(key => key + 10 >= Number(from) && key + 10 <= Number(to) &&
                (ctx.cursor == null || key <= Number(ctx.cursor)));
        },
        async apply(db, keys, ctx){
            if(keys.length > 0) await store.addCounts(db, 'total', [{
                bucket: 'tokens', value: String((ctx.direction || 1) * keys.length), lastIndex: 1
            }], ctx.asOfBlock);
        },
        async backfillBatch(db, cursor){
            const keys = source.filter(key => key > Number(cursor)).slice(0, 2);
            return keys.length === 0 ? { done: true } : { keys, nextCursor: keys[keys.length - 1], done: false };
        }
    };
}

function failingMarket(){
    return {
        name: 'market', mode: 'recompute', scopes: ['total'], tables: [],
        async collect(){ return []; },
        async apply(){ throw new Error('transient family fault'); },
        async backfillBatch(){ return { done: true }; }
    };
}

function seedTotal(venue, bucket, value){
    venue.sql.insert('stats_counts', { scope: 'total', bucket, value, last_index: 1, updated_block: 1 });
}

describe('stats shared-scope reset rebuild @regression @tier1', function(){
    afterEach(function(){
        sinon.restore();
        delete process.env.XCHAIN_STATS_BACKFILL_MS;
    });

    it('leaves the totals and readiness of other families alone when one family keeps failing', async function(){
        const venue = makeStatsDb();
        const source = [1, 2, 3];
        const families = [failingMarket(), deltaFamily(source)];
        seedMeta(venue, 'market', 7, true);
        seedMeta(venue, 'token', 3, true);
        seedTotal(venue, 'markets', 4);
        seedTotal(venue, 'tokens', 3);
        seedTotal(venue, 'orders', 9);

        for(let block = 14; block <= 16; block++){
            source.push(block - 10);
            await engine.refreshForBlock(venue.db, block, { families });
            assert.strictEqual((await engine.readiness(venue.db, { families })).token.ready, true);
        }

        assert.strictEqual(countValue(venue, 'total', 'markets'), 0);
        assert.strictEqual(countValue(venue, 'total', 'tokens'), 6);
        assert.strictEqual(countValue(venue, 'total', 'orders'), 9);
        venue.sql.close();
    });

    it('reverses rows a rebuild already counted when a reorg lands before it finishes', async function(){
        const venue = makeStatsDb();
        const source = [1, 2, 3, 4, 5, 6];
        const families = [deltaFamily(source)];
        seedMeta(venue, 'token', 6, true);
        seedTotal(venue, 'tokens', 6);
        let clock = 0;
        sinon.stub(Date, 'now').callsFake(() => clock++);
        process.env.XCHAIN_STATS_BACKFILL_MS = '2';

        await engine.restartFamily(venue.db, 'token', { families });
        await engine.refreshForBlock(venue.db, 16, { families });
        assert.deepStrictEqual((await engine.readiness(venue.db, { families })).token,
            { ready: false, cursor: '2', mode: 'delta' });
        assert.strictEqual(countValue(venue, 'total', 'tokens'), 2);

        const collected = await engine.collectRange(venue.db, 12, 16, { families });
        source.splice(1);
        await engine.applyRollback(venue.db, collected, 11, { families });
        assert.strictEqual(countValue(venue, 'total', 'tokens'), 1);
        for(let block = 12; block <= 16; block++){
            if(block <= 14) source.push(block - 10);
            await engine.refreshForBlock(venue.db, block, { families });
        }

        assert.strictEqual((await engine.readiness(venue.db, { families })).token.ready, true);
        assert.strictEqual(countValue(venue, 'total', 'tokens'), 4);
        venue.sql.close();
    });
});

describe('stats shared-scope bucket ownership @regression @tier1', function(){
    it('clears a whole shared scope only when every family restarts', async function(){
        const venue = makeStatsDb();
        const families = [failingMarket(), deltaFamily([])];
        for(const bucket of ['markets', 'tokens', 'retired_counter']) seedTotal(venue, bucket, 5);

        await engine.restartFamily(venue.db, 'market', { families });
        assert.deepStrictEqual(venue.sql.rows("SELECT bucket FROM stats_counts WHERE scope='total' ORDER BY bucket"),
            [{ bucket: 'retired_counter' }, { bucket: 'tokens' }]);
        await engine.restartAll(venue.db, { families });
        assert.deepStrictEqual(venue.sql.rows("SELECT bucket FROM stats_counts WHERE scope='total'"), []);
        venue.sql.close();
    });

    it('refuses a shared bucket with no owner and members kept under a shared scope', async function(){
        const venue = makeStatsDb();
        await assert.rejects(store.addCounts(venue.db, 'total', [{ bucket: 'unowned', value: '1' }], 5),
            /total\/unowned names no owner/);
        await assert.rejects(store.setCounts(venue.db, 'total', { unowned: '1' }, 5), /names no owner/);
        await assert.rejects(store.applyMembers(venue.db, 'total', { 1: { buckets: 'total:tokens' } }, 5),
            /scope of their own/);
        assert.deepStrictEqual(venue.sql.rows('SELECT * FROM stats_counts'), []);
        venue.sql.close();
    });
});
