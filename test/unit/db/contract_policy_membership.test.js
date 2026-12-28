'use strict';

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const Utility = require('../../../src/utility.js');
const lists = require('../../../src/db/lists/index.js');
const gateRegistry = require('../../../src/consensus/gate_registry.js');
const {
    readTickListPolicy, isAddressAllowedByTickPolicy
} = require('../../../src/db/database/tick_list_policy');

describe('contract token-policy point membership @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('uses one composite-indexed point query for a direct list', async function(){
        const receiver = {
            config: { NETWORK: 'regtest', COIN: 'BTC' },
            util: new Utility(),
            getListType: sinon.stub().callsFake(async (index, block, resolution) => {
                resolution.union = null;
                return 2;
            }),
            getListHeadIndex: sinon.stub().resolves(11),
            doQuery: sinon.stub().resolves([{ found: 1 }]),
        };
        assert.strictEqual(await lists.hasListItemId.call(receiver, 10, 1, 42), true);
        assert.match(receiver.doQuery.firstCall.args[0], /action_index=\? AND item_id=\? LIMIT 1/);
        assert.deepStrictEqual(receiver.doQuery.firstCall.args[1], [11, 42]);
    });

    it('finds point membership through a union without loading member lists', async function(){
        const receiver = {
            config: { NETWORK: 'regtest', COIN: 'BTC' },
            util: new Utility(),
            getListType: sinon.stub().callsFake(async (index, block, resolution) => {
                resolution.union = String(index) === '10' ? { rootIndex: 10, memberType: 2 } : null;
                return 2;
            }),
            getListHeadIndex: sinon.stub().callsFake(async index => index),
            doQuery: sinon.stub().callsFake(async (sql) => {
                if(sql.includes('item_id AS action_index')) return [{ action_index: 11 }];
                if(sql.includes('action_index=? AND item_id=?')) return [{ found: 1 }];
                throw new Error('unexpected query');
            }),
        };
        assert.strictEqual(await lists.hasListItemId.call(receiver, 10, 1, 42), true);
        const point = receiver.doQuery.getCalls().find(call =>
            call.args[0].includes('action_index=? AND item_id=?'));
        assert.deepStrictEqual(point.args[1], ['11', 42]);
    });

    it('checks allow and block membership without loading either complete list', async function(){
        const db = {
            config: { NETWORK: 'regtest', COIN: 'BTC' },
            util: new Utility(),
            getTokenInfo: sinon.stub().resolves({ ALLOW_LIST: 8, BLOCK_LIST: 9 }),
            getAddressId: sinon.stub().resolves(42),
            getList: sinon.stub().throws(new Error('complete list read')),
            getListItemIds: sinon.stub().throws(new Error('complete id list read')),
            hasListItemId: sinon.stub().callsFake(async index => index === 8),
        };
        const policy = await readTickListPolicy(
            db, 'TOK', 1, db.config, db.util, { pointMembership: true });
        assert.strictEqual(await isAddressAllowedByTickPolicy('address', policy), true);
        assert.deepStrictEqual(db.hasListItemId.args, [
            [8, 1, 42], [9, 1, 42],
        ]);
        sinon.assert.notCalled(db.getList);
        sinon.assert.notCalled(db.getListItemIds);
    });

    it('matches the full reader over many random direct and nested union lists', async function(){
        sinon.stub(gateRegistry, 'activeAt').returns(false);
        let seed = 0x51f15e;
        const random = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed;
        };
        for(let trial = 0; trial < 200; trial++){
            const types = new Map();
            const members = new Map();
            let next = 1;
            const direct = () => {
                const id = next++;
                types.set(String(id), 2);
                const values = new Set();
                const count = random() % 80;
                for(let i = 0; i < count; i++) values.add(1 + (random() % 250));
                members.set(String(id), [...values]);
                return String(id);
            };
            const union = (depth) => {
                const id = next++;
                types.set(String(id), 3);
                const roots = [direct()];
                const count = 1 + (random() % 5);
                for(let i = 1; i < count; i++)
                    roots.push(depth > 0 && (random() & 1) ? union(depth - 1) : direct());
                members.set(String(id), roots.map(Number));
                return String(id);
            };
            const root = union(2);
            const db = {
                config: { NETWORK: 'regtest', COIN: 'BTC' },
                util: new Utility(),
                getListRootIndex: async id => String(id),
                getListHeadIndex: async id => String(id),
                getListStoredType: async id => types.get(String(id)) || false,
                async doQuery(sql, args){
                    const id = String(args[0]);
                    if(sql.includes('FROM lists l') && sql.includes('l.type=3'))
                        return types.get(id) === 3 ? [{ action_index: id }] : [];
                    if(sql.includes('SELECT type FROM lists'))
                        return types.has(id) ? [{ type: types.get(id) }] : [];
                    if(sql.includes('item_id AS action_index')){
                        const rows = (members.get(id) || []).map(item_id => ({ action_index: item_id }));
                        return sql.includes('LIMIT 1') ? rows.slice(0, 1) : rows;
                    }
                    if(sql.includes('SELECT item_id FROM list_items'))
                        return (members.get(id) || []).map(item_id => ({ item_id }));
                    if(sql.includes('SELECT 1 AS found FROM list_items'))
                        return (members.get(id) || []).includes(Number(args[1])) ? [{ found: 1 }] : [];
                    throw new Error('unexpected query: ' + sql);
                },
            };
            db.getListType = lists.getListType.bind(db);
            db.getListItemIds = lists.getListItemIds.bind(db);
            db.hasListItemId = lists.hasListItemId.bind(db);
            const full = new Set(await db.getListItemIds(root, 1));
            for(let i = 0; i < 20; i++){
                const candidate = 1 + (random() % 300);
                assert.strictEqual(await db.hasListItemId(root, 1, candidate),
                    full.has(candidate), 'trial ' + trial + ', candidate ' + candidate);
            }
        }
    });
});
