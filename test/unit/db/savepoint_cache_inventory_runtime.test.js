'use strict';

// SPDX-License-Identifier: AGPL-3.0-or-later

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const crypto = require('crypto');
const sinon = require('sinon');
const Database = require('../../../src/db');
const Utility = require('../../../src/utility');
const statusActionCache = require('../../../src/db/index_tables/status_action_cache');
const { enforceTouchedSet } = require('../../../src/state_commitment/touch_guards');
const { PersistentSMT, MemoryNodeStore, EMPTY_ROOT_HEX } = require('../../../src/state_commitment/persistent_smt');
const { leafOrNull } = require('../../../src/state_commitment/leaf_values');
const M = require('../../../src/consensus/merkle');

function cloneRows(rows){
    return {
        addresses: new Map(rows.addresses),
        tickers: new Map(rows.tickers),
        statuses: new Map(rows.statuses),
        actions: new Map(rows.actions),
        ledger: new Map(rows.ledger),
        nextStatus: rows.nextStatus,
        nextAction: rows.nextAction,
    };
}

function restoreRows(rows, saved){
    for(const key of Object.keys(saved)) rows[key] = saved[key];
}

function maxId(map){
    return Math.max(0, ...Array.from(map.values(), row => Number(row.id)));
}

function makeStore(){
    return {
        addresses: new Map(), tickers: new Map(), statuses: new Map(), actions: new Map(),
        ledger: new Map(), nextStatus: 1, nextAction: 1,
    };
}

function installSql(db, rows){
    let savepoint = null;
    const connection = {
        query: sinon.stub().callsFake(async sql => {
            if(/^SAVEPOINT /.test(sql)) savepoint = cloneRows(rows);
            if(/^ROLLBACK TO SAVEPOINT /.test(sql)){
                const nextStatus = rows.nextStatus;
                const nextAction = rows.nextAction;
                restoreRows(rows, cloneRows(savepoint));
                // MariaDB rolls back dictionary rows but not AUTO_INCREMENT allocation.
                rows.nextStatus = nextStatus;
                rows.nextAction = nextAction;
            }
            return [];
        }),
        rollback: sinon.stub().resolves(),
        release: sinon.stub().resolves(),
    };
    db.transactionConnection = connection;
    sinon.stub(db, 'maybeApplyPendingRewards').resolves();
    sinon.stub(db, 'doQueryStrict').callsFake(async (sql, args) => {
        if(sql.includes('FROM index_addresses')){
            const row = Array.from(rows.addresses.values()).find(value => value.id === Number(args[0]));
            return row ? [{ address: row.name }] : [];
        }
        if(sql.includes('FROM index_tickers')){
            const row = Array.from(rows.tickers.values()).find(value => value.id === Number(args[0]));
            return row ? [{ tick: row.name }] : [];
        }
        throw new Error('unexpected strict SQL: ' + sql);
    });
    sinon.stub(db, 'doQuery').callsFake(async (sql, args = []) => {
        if(/SELECT id FROM index_addresses WHERE `address`=/.test(sql)){
            const row = rows.addresses.get(String(args[0]));
            return row ? [{ id: row.id }] : [];
        }
        if(/SELECT id FROM index_addresses ORDER BY id DESC/.test(sql))
            return maxId(rows.addresses) ? [{ id: maxId(rows.addresses) }] : [];
        if(/INSERT IGNORE INTO index_addresses \(`id`/.test(sql)){
            if(!rows.addresses.has(String(args[1]))) rows.addresses.set(String(args[1]), { id: Number(args[0]), name: String(args[1]) });
            return {};
        }
        if(/SELECT id FROM index_tickers WHERE LOWER\(tick\)=/.test(sql)){
            const found = Array.from(rows.tickers.values())
                .filter(row => row.name.toLowerCase() === String(args[0]))
                .sort((a, b) => a.id - b.id)[0];
            return found ? [{ id: found.id }] : [];
        }
        if(/SELECT id FROM index_tickers ORDER BY id DESC/.test(sql))
            return maxId(rows.tickers) ? [{ id: maxId(rows.tickers) }] : [];
        if(/INSERT IGNORE INTO index_tickers \(`id`/.test(sql)){
            if(!rows.tickers.has(String(args[1]))) rows.tickers.set(String(args[1]), { id: Number(args[0]), name: String(args[1]) });
            return {};
        }
        if(/SELECT id FROM index_statuses/.test(sql)){
            const id = rows.statuses.get(String(args[0]));
            return id === undefined ? [] : [{ id }];
        }
        if(/INSERT IGNORE INTO index_statuses/.test(sql)){
            if(!rows.statuses.has(String(args[0]))) rows.statuses.set(String(args[0]), rows.nextStatus++);
            return {};
        }
        if(/SELECT id FROM index_actions/.test(sql)){
            const id = rows.actions.get(String(args[0]));
            return id === undefined ? [] : [{ id }];
        }
        if(/INSERT IGNORE INTO index_actions/.test(sql)){
            if(!rows.actions.has(String(args[0]))) rows.actions.set(String(args[0]), rows.nextAction++);
            return {};
        }
        if(/^SELECT\s+action_index,\s+amount\s+FROM/s.test(sql)){
            const key = [sql.includes('credits') ? 'credits' : 'debits', ...args].join('|');
            return rows.ledger.has(key) ? [{ action_index: args[0], amount: rows.ledger.get(key).amount }] : [];
        }
        if(/^INSERT INTO (credits|debits|escrows)/.test(sql)){
            const table = /^INSERT INTO (credits|debits|escrows)/.exec(sql)[1];
            const key = [table, args[1], args[2], args[3]].join('|');
            rows.ledger.set(key, { amount: String(args[0]), action: Number(args[1]), addressId: Number(args[2]), tickId: Number(args[3]) });
            return {};
        }
        if(/^UPDATE\s+(credits|debits|escrows)/s.test(sql)) return {};
        return [];
    });
    return connection;
}

function recorder(db){
    const events = [];
    const wrapped = new WeakMap();
    function wrap(value, path){
        if(value === null || typeof value !== 'object') return value;
        if(wrapped.has(value)) return wrapped.get(value);
        if(value instanceof Map){
            const proxy = new Proxy(value, { get(target, prop){
                if(prop === 'set') return (key, item) => { events.push(path + '.set(' + String(key) + ')'); target.set(key, item); return proxy; };
                if(prop === 'delete') return key => { events.push(path + '.delete(' + String(key) + ')'); return target.delete(key); };
                if(prop === 'clear') return () => { events.push(path + '.clear()'); return target.clear(); };
                if(prop === 'get') return key => wrap(target.get(key), path + '[' + String(key) + ']');
                const out = Reflect.get(target, prop, target);
                return typeof out === 'function' ? out.bind(target) : out;
            }});
            wrapped.set(value, proxy);
            return proxy;
        }
        if(value instanceof Set){
            const proxy = new Proxy(value, { get(target, prop){
                if(prop === 'add') return item => { events.push(path + '.add(' + String(item) + ')'); target.add(item); return proxy; };
                if(prop === 'delete') return item => { events.push(path + '.delete(' + String(item) + ')'); return target.delete(item); };
                if(prop === 'clear') return () => { events.push(path + '.clear()'); return target.clear(); };
                const out = Reflect.get(target, prop, target);
                return typeof out === 'function' ? out.bind(target) : out;
            }});
            wrapped.set(value, proxy);
            return proxy;
        }
        const proxy = new Proxy(value, {
            get(target, prop, receiver){ return wrap(Reflect.get(target, prop, receiver), path + '.' + String(prop)); },
            set(target, prop, item, receiver){ events.push(path + '.' + String(prop) + '='); return Reflect.set(target, prop, item, receiver); },
        });
        wrapped.set(value, proxy);
        return proxy;
    }
    const proxy = new Proxy(db, {
        get(target, prop, receiver){
            const value = Reflect.get(target, prop, receiver);
            return String(prop).startsWith('_') ? wrap(value, 'db.' + String(prop)) : value;
        },
        set(target, prop, value, receiver){ events.push('db.' + String(prop) + '='); return Reflect.set(target, prop, value, receiver); },
    });
    return { proxy, events };
}

async function rootFor(touched, liveKey){
    const smt = new PersistentSMT(new MemoryNodeStore());
    let root = EMPTY_ROOT_HEX;
    for(const entry of touched){
        const [address, tick] = entry.split('\t');
        root = await smt.update(root, M.balanceKey('BTC', 'regtest', address, tick),
            leafOrNull(entry === liveKey ? '5' : '0'));
    }
    return root;
}

function makeDb(height = 0){
    const config = { NETWORK: 'regtest', COIN: 'BTC', BALANCE_DELTA_MODE: 'on' };
    const db = new Database('127.0.0.1', 3306, 'cache_inventory', 'u', 'p', { config, util: new Utility() });
    db.blockIndex = height;
    db._smtTouched = new Set();
    db._balanceDelta = new Map();
    return db;
}

describe('runtime savepoint cache inventory @regression @tier1', function(){
    afterEach(() => sinon.restore());

    it('records every Database property and collection write made by rolled-back contract effects', async function(){
        const rows = makeStore();
        const db = makeDb();
        installSql(db, rows);
        const seen = recorder(db);
        const dynamic = 'invalid: controller (' + crypto.randomBytes(8).toString('hex') + ')';

        await seen.proxy.createSavepoint('contract_effect');
        await seen.proxy.createStatus(dynamic);
        await seen.proxy.createAction('RUNTIME_' + dynamic.slice(-8));
        await seen.proxy.createLedgerChangeRecord('credits', 1, 'ROLLEDTICK', '3', 'rolled-address');

        assert.ok(seen.events.some(event => event.startsWith('db._statusActionIdCache.pending.status.set(')));
        assert.ok(seen.events.some(event => event.startsWith('db._statusActionIdCache.pending.action.set(')));
        assert.ok(seen.events.some(event => event.startsWith('db._smtTickNameCache.set(')));
        assert.ok(seen.events.some(event => event.startsWith('db._smtAddressNameCache.set(')));
        assert.ok(seen.events.some(event => event.startsWith('db._balanceDelta.set(')));
        assert.ok(seen.events.some(event => event.startsWith('db._smtTouched.add(')));

        await seen.proxy.rollbackToSavepoint('contract_effect');
        assert.strictEqual(seen.proxy._statusActionIdCache.pending.status.size, 0);
        assert.strictEqual(seen.proxy._statusActionIdCache.pending.action.size, 0);
        assert.strictEqual(seen.proxy._smtTickNameCache, null);
        assert.strictEqual(seen.proxy._smtAddressNameCache, null);
        assert.strictEqual(seen.proxy._balanceDelta, null);
        assert.ok(seen.proxy._smtTouched.has('rolled-address\tROLLEDTICK'), 'extra touched keys are retained deliberately');
    });

    it('reuses rolled-back address and ticker ids for new names without corrupting ledger or roots', async function(){
        const rows = makeStore();
        const db = makeDb();
        installSql(db, rows);

        await db.createSavepoint('contract_effect');
        await db.createLedgerChangeRecord('credits', 1, 'ROLLEDTICK', '3', 'rolled-address');
        const oldAddressId = rows.addresses.get('rolled-address').id;
        const oldTickId = rows.tickers.get('ROLLEDTICK').id;
        await db.rollbackToSavepoint('contract_effect');

        await db.createLedgerChangeRecord('credits', 2, 'LIVETICK', '5', 'live-address');
        const live = Array.from(rows.ledger.values()).find(row => row.action === 2);
        assert.strictEqual(rows.addresses.get('live-address').id, oldAddressId);
        assert.strictEqual(rows.tickers.get('LIVETICK').id, oldTickId);
        assert.deepStrictEqual(live, { amount: '5', action: 2, addressId: oldAddressId, tickId: oldTickId });
        assert.ok(db._smtTouched.has('live-address\tLIVETICK'));
        await enforceTouchedSet(db, 2, db._smtTouched, new Set(['live-address\tLIVETICK']));

        const actual = await rootFor(db._smtTouched, 'live-address\tLIVETICK');
        const expected = await rootFor(new Set(['live-address\tLIVETICK']), 'live-address\tLIVETICK');
        assert.strictEqual(actual, expected);
        assert.notStrictEqual(actual, EMPTY_ROOT_HEX);
    });

    it('retains the historical refusal below activation, then full rollback makes retry safe', async function(){
        const rows = makeStore();
        const db = makeDb(-1);
        const connection = installSql(db, rows);
        await db.createSavepoint('contract_effect');
        await db.createLedgerChangeRecord('credits', 1, 'ROLLEDTICK', '3', 'rolled-address');
        await db.rollbackToSavepoint('contract_effect');
        await db.createLedgerChangeRecord('credits', 2, 'LIVETICK', '5', 'live-address');

        assert.deepStrictEqual(Array.from(db._smtTouched), ['rolled-address\tROLLEDTICK']);
        await assert.rejects(enforceTouchedSet(db, 2, db._smtTouched,
            new Set(['live-address\tLIVETICK'])), /touched-set guard FAILED/);

        await db.rollbackTransaction();
        assert.strictEqual(db._smtTickNameCache, null);
        assert.strictEqual(db._smtAddressNameCache, null);
        assert.ok(connection.rollback.calledOnce, 'the server rolls back the refused block before retry');
    });

    it('does not depend on an enumerated list of composed status texts', async function(){
        const rows = makeStore();
        const db = makeDb();
        installSql(db, rows);
        const dynamic = 'invalid: age of a price (' + crypto.randomBytes(16).toString('hex') + ' seconds)';
        await db.createSavepoint('contract_effect');
        const rolledId = await db.createStatus(dynamic);
        await db.rollbackToSavepoint('contract_effect');
        assert.strictEqual(statusActionCache.read(db._statusActionIdCache, 'status', dynamic, true), undefined);
        const liveId = await db.createStatus(dynamic);
        assert.notStrictEqual(liveId, rolledId);
        assert.strictEqual(rows.statuses.get(dynamic), liveId);
    });
});
