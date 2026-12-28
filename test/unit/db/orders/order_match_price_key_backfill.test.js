'use strict';

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const Utility = require('../../../../src/utility.js');
const rowsMethods = require('../../../../src/db/orders/order_rows.js');
const startupMethods = require('../../../../src/XChainIndexer/startup.js');

function row(action_index, give_amount, get_amount, give_ownership=0, get_ownership=0){
    return { action_index, give_amount, get_amount, give_ownership, get_ownership,
        match_price_key: null };
}

function fakeDb(rows, failUpdate=0){
    let updates = 0;
    let maxSelected = 0;
    const db = {
        util: new Utility({ COIN: 'BTC', NETWORK: 'regtest' }),
        async doQuery(sql, args){
            if(/SELECT[\s\S]+FROM orders[\s\S]+match_price_key IS NULL/.test(sql)){
                const limit = args[0];
                const selected = rows.filter(item => item.match_price_key === null).slice(0, limit)
                    .map(item => ({ ...item }));
                maxSelected = Math.max(maxSelected, selected.length);
                return selected;
            }
            if(/UPDATE orders/.test(sql)){
                updates++;
                if(failUpdate === updates) throw new Error('simulated stop');
                const count = args.length / 3;
                for(let index = 0; index < count; index++){
                    const target = rows.find(item => item.action_index === args[index * 2]);
                    if(target && target.match_price_key === null)
                        target.match_price_key = args[index * 2 + 1];
                }
                return { affectedRows: count };
            }
            throw new Error('unexpected query: ' + sql);
        },
        metrics(){ return { updates, maxSelected }; },
    };
    return db;
}

describe('ORDER match price-key startup backfill @regression @tier1', function(){
    it('writes exact JavaScript keys in bounded restart-safe batches', async function(){
        const records = [row(1, '2', '3'), row(2, '5', '7'),
            row(3, null, '9', 1, 0), row(4, null, null)];
        const interrupted = fakeDb(records, 2);
        await assert.rejects(() => rowsMethods.backfillOrderMatchPriceKeys.call(interrupted, 2),
            /simulated stop/);
        assert.notStrictEqual(records[0].match_price_key, null);
        assert.notStrictEqual(records[1].match_price_key, null);
        assert.strictEqual(records[2].match_price_key, null);
        assert.strictEqual(records[3].match_price_key, null);

        const restarted = fakeDb(records);
        assert.strictEqual(await rowsMethods.backfillOrderMatchPriceKeys.call(restarted, 2), 2);
        for(const record of records){
            assert.strictEqual(record.match_price_key, rowsMethods.matchPriceKey(restarted.util,
                record.give_amount, record.get_amount,
                record.give_ownership, record.get_ownership));
        }
        assert.strictEqual(restarted.metrics().maxSelected, 2);
    });

    it('keeps schema readiness false until every missing key is backfilled', async function(){
        const calls = [];
        const indexer = {
            schemaReady: true, stopFlag: false, indexerDbName: 'indexer',
            indexerDb: {
                createDatabase: async () => true,
                verifyDatabase: async () => true,
                verifyTables: async () => true,
                runMigrations: async () => { calls.push('migrate'); return { lockSkipped: false }; },
                backfillOrderMatchPriceKeys: async () => { calls.push('backfill'); },
                warnOnOrphanIndexIds: async () => { calls.push('probe'); },
                warnOnLegacyReorgCursor: async () => {},
            },
            util: { throwError(message){ throw new Error(message); }, sleep: async () => {} },
            checkDecoderReorgHalt: async () => {}, resolveBtcChainId: async () => {}, hubDbSync: null,
        };
        await startupMethods.verifyIndexerDatabase.call(indexer);
        assert.deepStrictEqual(calls, ['migrate', 'backfill', 'probe']);
        assert.strictEqual(indexer.schemaReady, true);
    });
});
