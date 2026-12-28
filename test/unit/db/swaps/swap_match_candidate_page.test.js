'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { getTestConfig } = require('../../../fixtures/config');
const Utility = require('../../../../src/utility');
const Database = require('../../../../src/db');

function makeDb(){
    const util = new Utility();
    sinon.stub(util, 'logError');
    return new Database('127.0.0.1', 3306, 'xchain_btc_regtest', 'u', 'p', {
        config: getTestConfig(), util,
    });
}

function detail(actionIndex){
    return {
        action_index: actionIndex,
        give_tick: 'GET', give_amount: '5', give_ownership: 0,
        get_coin: 'BTC', get_tick: 'GIVE', get_amount: '10', get_ownership: 0,
        source: `maker-${actionIndex}`, get_address: `maker-${actionIndex}`,
        expiration: 999, allow_list: null, block_list: null, memo: null,
        status: 'valid', swap_status: 'open', payout_legs: null,
        block_index: 1, block_time: 1,
        edit_expiration: null, edit_allow_list: null, edit_block_list: null,
        has_edit_allow_list: 0, has_edit_block_list: 0,
    };
}

describe('findSwapMatches bounded hydration @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('reads one ordered candidate page and hydrates all details in one statement', async function(){
        const db = makeDb();
        sinon.stub(db, 'createAddress').resolves(42);
        sinon.stub(db, 'getSwapInfo').rejects(new Error('per-offer hydration is forbidden'));
        const query = sinon.stub(db, 'doQuery');
        query.onCall(0).resolves([{ action_index: 20 }, { action_index: 21 }]);
        query.onCall(1).resolves([detail(21), detail(20)]);

        const rows = await db.findSwapMatches({
            SOURCE: 'taker', ACTION_INDEX: 7, BLOCK_INDEX: 200, BLOCK_TIME: 900,
            GIVE_OWNERSHIP: 0, GET_OWNERSHIP: 0,
        }, 19, 128);

        assert.deepStrictEqual(rows.map(row => row.ACTION_INDEX), [20, 21]);
        assert.strictEqual(query.callCount, 2);
        const candidates = query.firstCall.args[0].replace(/\s+/g, ' ');
        assert.match(candidates, /s2\.action_index\s*>\s*\?/i);
        assert.match(candidates, /s2\.give_ownership\s*=\s*s1\.get_ownership/i);
        assert.match(candidates, /s2\.get_ownership\s*=\s*s1\.give_ownership/i);
        assert.match(candidates, /s2\.give_amount\s+REGEXP\s+'\[1-9\]'/i);
        assert.match(candidates, /s2\.get_amount\s+REGEXP\s+'\[1-9\]'/i);
        assert.match(candidates, /swap_edits/i);
        assert.match(candidates, /list_items/i);
        assert.match(candidates, /ORDER BY\s+s2\.action_index ASC\s+LIMIT \?/i);
        assert.deepStrictEqual(query.firstCall.args[1].slice(-2), [19, 128]);
        const details = query.secondCall.args[0].replace(/\s+/g, ' ');
        assert.match(details, /s1\.action_index IN \(\?,\?\)/i);
    });

    it('pushes origin and token address lists into the candidate page', async function(){
        const db = makeDb();
        sinon.stub(db, 'createAddress').callsFake(async value => ({
            taker: 10, destination: 20,
        })[value] || 99);
        sinon.stub(db, 'getTokenInfo').callsFake(async tick => tick === 'GET'
            ? { TICK: 'GET', ALLOW_LIST: 30, BLOCK_LIST: 31 }
            : { TICK: 'GIVE', ALLOW_LIST: 32, BLOCK_LIST: 33 });
        sinon.stub(db, 'getList').callsFake(async id => ({
            30: ['destination'], 31: [], 32: ['maker-allowed'], 33: ['maker-blocked'],
            40: ['maker-allowed', 'maker-source'], 41: ['maker-blocked', 'blocked-source'],
        })[Number(id)] || []);
        const query = sinon.stub(db, 'doQuery').resolves([]);
        const origin = {
            ACTION_INDEX: 7, SOURCE: 'taker', GET_ADDRESS: 'destination',
            GIVE_TICK: 'GIVE', GET_TICK: 'GET',
            GIVE_AMOUNT: '10', GET_AMOUNT: '5',
            GIVE_OWNERSHIP: 0, GET_OWNERSHIP: 0,
            ALLOW_LIST: 40, BLOCK_LIST: 41,
            BLOCK_INDEX: 200, BLOCK_TIME: 900,
        };

        const policy = await db.prepareSwapMatchPolicy(origin);
        await db.findSwapMatches(origin, 0, 128, policy);

        const sql = query.lastCall.args[0].replace(/\s+/g, ' ');
        assert.match(sql, /a3\.address COLLATE utf8_bin IN \(/i);
        assert.match(sql, /a3\.address COLLATE utf8_bin NOT IN \(/i);
        assert.match(sql, /a2\.address COLLATE utf8_bin IN \(/i);
        assert.match(sql, /a2\.address COLLATE utf8_bin NOT IN \(/i);
        assert.ok(query.lastCall.args[1].includes('maker-allowed'));
        assert.ok(query.lastCall.args[1].includes('maker-blocked'));
        assert.ok(query.lastCall.args[1].includes('maker-source'));
        assert.ok(query.lastCall.args[1].includes('blocked-source'));
    });
});
