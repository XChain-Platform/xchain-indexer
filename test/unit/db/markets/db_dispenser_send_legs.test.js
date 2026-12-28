'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { getTestConfig } = require('../../../fixtures/config.js');
const Utility = require('../../../../src/utility.js');
const Database = require('../../../../src/db/index.js');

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

    it('keeps the staged one-row grouping', async function(){
        const db = dbFor('regtest');
        await db.findDispenserSends(7, 1);
        const sql = db._queries[0].sql;
        assert.doesNotMatch(sql, /s1\.leg_ordinal/);
        assert.match(sql, /GROUP BY s1\.action_index$/);
    });
});
