'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { getTestConfig } = require('../../../fixtures/config.js');
const Utility = require('../../../../src/utility.js');
const Database = require('../../../../src/db/index.js');
const gates = require('../../../../src/protocol_changes.js');
const legs = gates.get('dispenser_send_legs_activation.DISPENSER_SEND_LEGS_ACTIVATION');

function dbFor(network){
    const config = getTestConfig();
    config.COIN = 'BTC';
    config.NETWORK = network;
    const db = new Database('127.0.0.1', 3306, 'test', 'u', 'p',
        { config, util: new Utility() });
    db._queries = [];
    sinon.stub(db, 'doQuery').callsFake(async (sql, args) => {
        db._queries.push({ sql: sql.replace(/\s+/g, ' '), args });
        return [];
    });
    return db;
}

describe('dispenser SEND leg reads @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('keeps the one-row grouping where the legs rule is not active', async function(){
        for(const [network, height] of [['mainnet', legs['BTC:mainnet'] - 1], ['testnet', legs['BTC:testnet'] - 1], ['regtest', -1],
            ['regtest', undefined], ['regtest', null], ['regtest', 'not-a-height']]){
            const db = dbFor(network);
            await db.findDispenserSends(7, height);
            const sql = db._queries[0].sql;
            assert.doesNotMatch(sql, /s1\.leg_ordinal|ORDER BY/, network + ' ' + height);
            assert.match(sql, /s1\.action_index=\? GROUP BY s1\.action_index$/, network + ' ' + height);
            sinon.restore();
        }
    });

    it('returns one row per leg in wire order from the activation', async function(){
        const db = dbFor('regtest');
        await db.findDispenserSends(7, 0);
        const sql = db._queries[0].sql;
        assert.match(sql, /GROUP BY s1\.action_index, s1\.leg_ordinal, /);
        assert.match(sql, /ORDER BY s1\.leg_ordinal ASC, /);
    });

    it('groups and orders by every column it returns', async function(){
        const db = dbFor('regtest');
        await db.findDispenserSends(7, 0);
        const sql = db._queries[0].sql;
        const names = (text) => text.split(',').map(c => c.trim().split(' ')[0]);
        const selected = names(sql.match(/^SELECT (.*?) FROM /)[1]);
        const grouped = names(sql.match(/GROUP BY (.*?) ORDER BY/)[1]);
        const ordered = names(sql.match(/ORDER BY (.*)$/)[1]);
        assert.strictEqual(selected.length, 5);
        assert.deepStrictEqual(selected.filter(c => !grouped.includes(c)), []);
        // The source is the one sender of the action, so it cannot order two rows.
        assert.deepStrictEqual(selected.filter(c => !ordered.includes(c)), ['a2.address']);
    });
});
