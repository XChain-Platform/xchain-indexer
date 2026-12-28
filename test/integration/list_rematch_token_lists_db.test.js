/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 *
 * Checks on a real MariaDB which open orders and swaps a changed address list looks up.
 * Skips itself when TEST_DB_PASS is unset; run it with bin/run-db-tiers.sh.
 */

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const { decoderQuery, indexerQuery, createDatabases, createDecoderSchema,
        resetDecoderDb, resetIndexerDb, closeAll } = require('./setup/db-connection');
const DecoderSeeder = require('./setup/decoder-seeder');
const { initIndexer, processBlocks, destroyIndexer, destroyFileIndexers } = require('./setup/indexer-launcher');
const { seedGas } = require('./setup/gas-seeder');
const { getOpenMarketsByTokenList } = require('../../src/db/lists/rematch.js');

const OWNER = 'msK1rsgNVFPM4cR3X5rngczTKa6EtT4WKD';
const OTHER = 'mjifPngDYQ6HHPNQdGk1kQuFkJWEiQksQp';
const T0    = 1700060000;

describe('open markets of an edited address list @integration', function () {
    this.timeout(300000);
    let seeder, indexer, db;

    before(async function () {
        if (process.env.TEST_DB_PASS === undefined) return this.skip();
        await createDatabases(__filename);
        await createDecoderSchema();
    });
    beforeEach(async function () {
        await resetDecoderDb();
        await resetIndexerDb();
        seeder = new DecoderSeeder(decoderQuery);
        await seedGas(seeder, { blockIndex: 99, addresses: [OWNER] });
        indexer = await initIndexer();
        await processBlocks(indexer);
        db = indexer.indexerDb;
    });
    afterEach(async function () { if (indexer) await destroyIndexer(indexer); indexer = null; });
    after(async function () {
        if (process.env.TEST_DB_PASS === undefined) return;
        await destroyFileIndexers(__filename);
        await closeAll();
    });

    // Raise the action counter so that the next action takes this index.
    const nextIndex = index => indexerQuery(
        'INSERT INTO actions (action_index, block_index, action_id) SELECT ?, 99, MIN(action_id) FROM actions', [index - 1]);

    async function block(height, ...actions) {
        await seeder.seedBlock(height, T0 + (height - 100) * 600, actions.map(data => ({ source: OWNER, data })));
        await processBlocks(indexer);
        const [row] = await indexerQuery(`SELECT l.action_index, l.list_action_index, s.status FROM lists l
            INNER JOIN index_statuses s ON (s.id=l.status_id) ORDER BY l.action_index DESC LIMIT 1`);
        return row && [Number(row.action_index), row.list_action_index === null ? null : Number(row.list_action_index), row.status];
    }

    // Store one list with edits, tokens that name it or an edit, and markets in both states.
    async function market(root, edits) {
        const open = Number(await db.createStatus('open')), done = Number(await db.createStatus('complete'));
        for (const [index, parent] of [[root, null], [root + 1, null], ...edits])
            await indexerQuery('INSERT INTO lists (action_index, type, list_action_index) VALUES (?, 2, ?)', [index, parent]);
        const last = edits[edits.length - 1][0];
        for (const [tick, allow, deny] of [[901, root, null], [902, null, last], [903, root + 1, null], [904, null, null], [905, edits[0][0], root]])
            await indexerQuery('INSERT INTO tokens (tick_id, allow_list, block_list) VALUES (?, ?, ?)', [tick, allow, deny]);
        for (const [k, kind] of ['order', 'swap'].entries())
            for (const [n, [give, get, states]] of [[901, 904, [open]], [904, 902, [open]], [903, 904, [open]], [904, 904, [open]],
                [901, 902, [open, done]], [905, 901, [done, open]]].entries()) {
                const index = 100000 + k * 1000 + n * 10;
                await indexerQuery(`INSERT INTO ${kind}s (action_index, give_tick_id, get_tick_id) VALUES (?, ?, ?)`, [index, give, get]);
                for (const [s, status] of states.entries())
                    await indexerQuery(`INSERT INTO ${kind}_statuses (action_index, ${kind}_action_index, status_id) VALUES (?, ?, ?)`, [index + s, index, status]);
            }
    }
    const found = { order: [100000, 100010, 100050], swap: [101000, 101010, 101050] };
    const sorted = rows => rows.map(Number).sort((a, b) => a - b);

    for (const [root, edit] of [[950, 1020], [9500, 12000]]) {
        it(`records edit ${edit} of list ${root} beside an open order`, async function () {
            await block(100, 'ISSUE|0|GIVE|1000|100|0|given|100', 'ISSUE|0|WANT|1000|100|0|wanted|100',
                'ORDER|0|BTC|GIVE|1|0|BTC|WANT|1|0|' + OWNER + '|' + (T0 + 5000000) + '|||');
            await nextIndex(root);
            assert.deepStrictEqual(await block(101, 'LIST|0|2||' + OTHER), [root, null, 'valid']);
            assert.deepStrictEqual(await block(102, 'LIST|1|1|' + root + '||' + OWNER), [root + 1, root, 'valid']);
            await nextIndex(edit);
            assert.deepStrictEqual(await block(103, 'LIST|1|2|' + root + '||' + OWNER), [edit, root, 'valid']);
            assert.deepStrictEqual(await block(104, 'LIST|1|1|' + edit + '||' + OWNER), [edit + 1, root, 'valid'],
                'an edit of an edit belongs to the list');
        });

        it(`matches open markets of list ${root} with edit ${edit}`, async function () {
            await market(root, [[root + 2, root], [edit, root], [edit + 1, edit]]);
            for (const kind of ['order', 'swap'])
                assert.deepStrictEqual(sorted(await getOpenMarketsByTokenList(db, String(root), kind)), found[kind], kind);
        });
    }

    it('matches open markets of any list in the edit chain', async function () {
        await market(950, [[960, 950], [970, 960]]);
        const edits = { order: [100010, 100050], swap: [101010, 101050] };
        const lastEdit = { order: [100010], swap: [101010] }, other = { order: [100020], swap: [101020] };
        const wanted = [['950', found], [950, found], ['0950', found], ['950.0', found], ['960', edits], [970, lastEdit],
            ['951', other], ['99', { order: [], swap: [] }]];
        for (const kind of ['order', 'swap'])
            for (const [value, markets] of wanted)
                assert.deepStrictEqual(sorted(await getOpenMarketsByTokenList(db, value, kind)), markets[kind], kind + ' ' + value);
    });
});
