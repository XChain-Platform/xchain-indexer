/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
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
 *
 * Refuse fills, edits and dispenses of market items whose expiration
 * has passed at the triggering block time once the expiry cap is armed.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const { createBook } = require('./helpers/expiry_book');
const passes = require('../../../../src/utility/block_passes');
const orderValidator = require('../../../../src/actions/order/validate');
const swapValidator = require('../../../../src/actions/swap/validate');
const dispenserValidator = require('../../../../src/actions/dispenser/validate');

async function validateEdit(book, type, index, expiration, time = 1001){
    const upper = type.toUpperCase();
    const handler = {
        config: { ...book.db.config, INTEGER_FIELDS: {}, MAX_MEMO_LENGTH: 1000 },
        indexerDb: book.db,
        actions: { protocolChanges: { async isEnabled(){ return false; } } },
        util: {
            isNull: value => value == null,
            storesAsNull: () => false,
            bclte: (a, b) => BigInt(a) <= BigInt(b),
            bclt: (a, b) => BigInt(a) < BigInt(b),
        },
    };
    const state = {
        format: 2, error: null,
        data: { SOURCE: 'X', BLOCK_INDEX: 101, BLOCK_TIME: time, EXPIRATION: 5000,
            [upper + '_ACTION_INDEX']: index },
        [type + 'Info']: { SOURCE: 'X', EXPIRATION: expiration, [upper + '_STATUS']: 'open' },
    };
    if(type === 'dispenser')
        await dispenserValidator.validateDispenserEditRules.call(handler, state);
    else
        await (type === 'order' ? orderValidator : swapValidator).validateGeneral(handler, state);
    return state.error;
}

describe('deferred market expiry access @regression @tier1', function(){
    let book;
    afterEach(function(){ if(book) book.close(); book = null; });

    for(const type of ['order', 'swap']){
        it(`${type}: an expired origin cannot rematch a live counterparty`, async function(){
            book = createBook();
            book.seed(type, 1, 5000);
            book.seed(type, 100, 1000, 'Y');
            assert.deepStrictEqual(await book.candidates(type), []);
        });

        it(`${type}: rematching uses the triggering block clock`, async function(){
            const Handler = require(`../../../../src/actions/${type}_match`);
            const info = { ACTION_INDEX: 100, SOURCE: 'X', BLOCK_INDEX: 10, BLOCK_TIME: 900,
                [type.toUpperCase() + '_STATUS']: 'open' };
            let seen;
            const title = type === 'order' ? 'Order' : 'Swap';
            const handler = new Handler({
                config: { NETWORK: 'regtest', COIN: 'BTC' },
                util: { isNull: value => value == null },
                indexerDb: {
                    async ['get' + title + 'Info'](){ return info; },
                    async ['find' + title + 'Matches'](data){ seen = data; return false; },
                },
            });
            await handler.parse([], { ACTION_INDEX: 200, BLOCK_INDEX: 101, BLOCK_TIME: 1001,
                [type.toUpperCase() + '_ACTION_INDEX']: 100 });
            assert.strictEqual(seen.BLOCK_TIME, 1001);
            assert.strictEqual(seen.BLOCK_INDEX, 101);
            assert.strictEqual(seen.ACTION_INDEX, 100);
            assert.strictEqual(info.BLOCK_TIME, 900);
        });
    }

    for(const type of ['order', 'swap', 'dispenser']){
        it(`${type}: item 26 cannot fill in the block after a capped expiry sweep`, async function(){
            book = createBook();
            for(let i = 1; i <= 26; i++) book.seed(type, i, 1000);
            let statusIndex = 1000;
            const actions = {
                async processAction(_name, _payload, data){
                    book.sql.prepare(`INSERT INTO ${type}_statuses VALUES (?, ?, 3)`)
                        .run(++statusIndex, data.ACTION_INDEX);
                },
            };
            await passes.processExpirations.call({ config: book.db.config }, actions, book.db, 100, 1001);
            assert.strictEqual((await book.db.getExpiredItems(1001)).length, 1);
            book.seed(type, 100, 5000, 'Y');
            const matches = await book.candidates(type, 1002, 101);
            if(type === 'order'){
                for(const index of matches)
                    book.sql.prepare('INSERT INTO order_matches VALUES (?)').run(index);
                assert.strictEqual(book.sql.prepare('SELECT COUNT(*) AS n FROM order_matches WHERE give_action_index=26').get().n, 0);
            }
            assert.deepStrictEqual(matches, []);
            await passes.processExpirations.call({ config: book.db.config }, actions, book.db, 101, 1002);
            assert.strictEqual(book.sql.prepare(`SELECT status_id FROM ${type}_statuses
                WHERE ${type}_action_index=26 ORDER BY action_index DESC LIMIT 1`).get().status_id, 3);
        });

        it(`${type}: matching uses valid non-null edits, null-as-zero and the strict boundary`, async function(){
            book = createBook();
            book.seed(type, 100, 5000, 'Y');
            book.seed(type, 1, 1000);
            book.seed(type, 2, 1000); book.edit(type, 2, 200, 2000); book.edit(type, 2, 201, null);
            book.seed(type, 3, 5000); book.edit(type, 3, 202, 1000);
            book.seed(type, 4, null);
            book.seed(type, 5, 1001);
            book.seed(type, 6, 1000); book.edit(type, 6, 203, 5000, false);
            book.seed(type, 7, 5000); book.edit(type, 7, 204, 0);
            assert.deepStrictEqual(await book.candidates(type), [2, 5]);
            assert.deepStrictEqual(await book.candidates(type, 1000), [1, 2, 3, 5, 6]);
        });

        for(const expiration of [1000, null, 0]){
            it(`${type}: cannot extend a deferred item with expiration ${expiration}`, async function(){
                book = createBook();
                book.seed(type, 1, expiration);
                assert.strictEqual(await validateEdit(book, type, 1, expiration),
                    `invalid: ${type.toUpperCase()}_ACTION_INDEX (${type} expired)`);
            });
        }

        it(`${type}: edit checks the existing overlay, including a zero edit`, async function(){
            book = createBook();
            book.seed(type, 1, 5000);
            book.edit(type, 1, 200, 0);
            book.edit(type, 1, 201, null);
            book.edit(type, 1, 202, 9000, false);
            assert.strictEqual(await validateEdit(book, type, 1, 5000),
                `invalid: ${type.toUpperCase()}_ACTION_INDEX (${type} expired)`);
        });

        it(`${type}: accepts boundary and extended items for editing`, async function(){
            book = createBook();
            book.seed(type, 1, 1001);
            assert.strictEqual(await validateEdit(book, type, 1, 1001), null);
            book.seed(type, 2, 1000); book.edit(type, 2, 200, 2000); book.edit(type, 2, 201, null);
            assert.strictEqual(await validateEdit(book, type, 2, 2000), null);
        });

        it(`${type}: below activation keeps stale candidates and performs no edit expiry query`, async function(){
            book = createBook('testnet');
            book.seed(type, 1, 1000); book.seed(type, 100, 5000, 'Y');
            assert.deepStrictEqual(await book.candidates(type, 1001, 1), [1]);
            book.queries.length = 0;
            assert.strictEqual(await validateEdit(book, type, 1, 1000), null);
            assert.deepStrictEqual(book.queries, []);
        });
    }
});
