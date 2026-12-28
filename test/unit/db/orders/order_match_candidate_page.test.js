'use strict';

const assert = require('assert');
const sinon = require('sinon');
const methods = require('../../../../src/db/orders/order_info.js');

describe('ORDER match candidate pages @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    function dbWith(rows){
        return {
            createAddress: sinon.stub().resolves(77),
            doQuery: sinon.stub().resolves(rows),
            util: { bclt: (a, b) => Number(a) < Number(b) },
        };
    }

    const order = {
        ACTION_INDEX: 101,
        SOURCE: 'source',
        GIVE_PRICE_KEY: '2'.padEnd(320, '0'),
        BLOCK_TIME: 1700000000,
        EXPIRATION: 1800000000,
        MATCH_BOOK_KEY: {
            give_coin_id: 1, give_tick_id: 2,
            get_coin_id: 3, get_tick_id: 4,
        },
    };

    it('reads one bounded post-activation page in settlement order', async function(){
        const db = dbWith([{ coin: 'BTC', action_index: 201, match_price_key: 'k', fill_count: 3 }]);
        const rows = await methods.getOrderMatchCandidatePage.call(db, order, {
            limit: 128,
            priceCross: true,
            oldestEqualPriceFirst: true,
        });
        assert.strictEqual(rows.length, 1);
        const [sql, args] = db.doQuery.firstCall.args;
        assert.match(sql, /o2\.match_price_key\s*>=\s*\?/);
        assert.doesNotMatch(sql, /orders o1/);
        assert.match(sql, /o2\.match_price_key IS NOT NULL/);
        assert.match(sql, /AS fill_count/);
        assert.match(sql, /ORDER BY\s+o2\.match_price_key DESC,\s*o2\.action_index ASC/);
        assert.match(sql, /LIMIT \?/);
        assert.strictEqual(args.at(-1), 128);
    });

    it('reads the pair ids once for constant index bounds', async function(){
        const db = dbWith([{ give_coin_id: 1, give_tick_id: null, get_coin_id: 2, get_tick_id: 3 }]);
        const book = await methods.getOrderMatchBookKey.call(db, 101);
        assert.deepStrictEqual(book, {
            give_coin_id: 1, give_tick_id: null, get_coin_id: 2, get_tick_id: 3,
        });
        sinon.assert.calledWith(db.doQuery, sinon.match(/FROM orders/), [101]);
    });

    it('uses a strict keyset cursor and legacy crossing direction', async function(){
        const db = dbWith([]);
        const afterPriceKey = '1'.padEnd(320, '0');
        await methods.getOrderMatchCandidatePage.call(db, order, {
            limit: 64,
            priceCross: false,
            oldestEqualPriceFirst: false,
            afterPriceKey,
            afterActionIndex: 900,
        });
        const [sql, args] = db.doQuery.firstCall.args;
        assert.match(sql, /o2\.match_price_key\s*<=\s*\?/);
        assert.match(sql, /o2\.match_price_key\s*<\s*\?/);
        assert.match(sql, /o2\.action_index\s*<\s*\?/);
        assert.match(sql, /ORDER BY\s+o2\.match_price_key DESC,\s*o2\.action_index DESC/);
        assert.ok(args.includes(afterPriceKey));
        assert.ok(args.includes(900));
    });

    it('has no unbounded whole-book count query', function(){
        assert.strictEqual(methods.getOrderMatchReadCounts, undefined);
    });
});
