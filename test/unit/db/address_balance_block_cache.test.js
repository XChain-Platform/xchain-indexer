/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const ledgerChecks = require('../../../src/db/database/ledger_checks.js');
const cache = require('../../../src/db/database/address_balance_block_cache.js');
const { txEpochStore } = require('../../../src/db/shared.js');

const SCALE = 18;
const UNIT = 10n ** 18n;

function atom(value){
    let text = String(value);
    let neg = text[0] === '-';
    if(neg) text = text.slice(1);
    let [whole, fraction=''] = text.split('.');
    let out = BigInt(whole || '0') * UNIT + BigInt((fraction + '0'.repeat(SCALE)).slice(0, SCALE));
    return neg ? -out : out;
}

function decimal(value){
    let neg = value < 0n;
    if(neg) value = -value;
    let whole = value / UNIT;
    let fraction = String(value % UNIT).padStart(SCALE, '0').replace(/0+$/, '');
    return (neg ? '-' : '') + whole + (fraction ? '.' + fraction : '');
}

const util = {
    isNull: value => value === null || value === undefined,
    isNumeric: value => value !== '' && value !== null && value !== undefined &&
        /^-?[0-9]+([.][0-9]+)?$/.test(String(value)),
    bcadd: (a, b) => decimal(atom(a || 0) + atom(b || 0)),
    bcsub: (a, b) => decimal(atom(a || 0) - atom(b || 0)),
};

function rng(seed){
    let state = BigInt(seed);
    return () => {
        state = (state * 1103515245n + 12345n) & 0x7fffffffn;
        return Number(state) / 0x80000000;
    };
}

function amount(random, decimals){
    let places = decimals === 0 && random() < 0.35 ? 8 : decimals;
    let units = BigInt(1 + Math.floor(random() * 100000));
    let divisor = 10n ** BigInt(places);
    return decimal(units * UNIT / divisor);
}

function sumRows(rows){
    let total = 0n;
    for(const row of rows) total += atom(row.amount);
    return decimal(total);
}

function selected(events, table, address, tick, predicate){
    return events.filter(row => row.table === table && row.address === address &&
        (tick === null || tick === undefined || Number(row.tick) === Number(tick)) && predicate(row));
}

function grouped(events, table, address, tick, predicate){
    let byTick = new Map();
    for(const row of selected(events, table, address, tick, predicate)){
        if(!byTick.has(row.tick)) byTick.set(row.tick, []);
        byTick.get(row.tick).push(row);
    }
    return [...byTick].map(([tickId, rows]) => ({
        ledger_side: table, tick_id: tickId, amount: sumRows(rows), non_canonical: 0
    }));
}

function makeDb(events, options = {}){
    const currentActions = events.filter(row => row.block === 20).map(row => row.action);
    const nextAction = events.reduce((max, row) => Math.max(max, row.action), 0) + 1;
    const db = {
        util,
        blockIndex: 20,
        _vmSnapshotMemo: new Map(),
        _currentBlockFirstActionIndex: options.firstAction ||
            (currentActions.length ? Math.min(...currentActions) : nextAction),
        queryLog: [],
        legacyLog: [],
        createAddress: async address => Number(address),
        async doQuery(sql, args){
            const record = { sql, args: args.slice(), rowsRead: 0 };
            this.queryLog.push(record);
            const current = sql.includes('m.action_index>=?');
            const bounded = current && sql.includes('m.action_index>=? AND m.action_index<?');
            let offset = 0;
            let out = [];
            for(const table of ['credits', 'debits']){
                let address = Number(args[offset++]);
                let lower = null;
                let upper = null;
                if(current) lower = Number(args[offset++]);
                if(!current || bounded) upper = Number(args[offset++]);
                let tick = null;
                if(sql.includes('m.tick_id=?')) tick = Number(args[offset++]);
                const predicate = current
                    ? row => row.action >= lower && (upper === null || row.action < upper)
                    : row => row.action < upper;
                const rows = selected(events, table, address, tick, predicate);
                record.rowsRead += rows.length;
                out.push(...grouped(events, table, address, tick, predicate));
            }
            return out;
        },
        async getAddressCreditDebit(table, address, ignored, block, action, tick){
            this.legacyLog.push({ table, address, block, action, tick });
            const rows = selected(events, table, Number(address), tick,
                row => action !== null && action !== undefined ? row.action < Number(action) :
                    (block !== null && block !== undefined ? row.block < Number(block) : true));
            let out = [];
            for(const row of rows)
                out[row.tick] = util.bcadd(out[row.tick] || 0, row.amount, SCALE);
            return out;
        }
    };
    db.getAddressBalances = ledgerChecks.getAddressBalances;
    return db;
}

function plain(value){
    return Object.fromEntries(Object.keys(value).sort((a, b) => Number(a) - Number(b))
        .map(key => [key, decimal(atom(value[key]))]));
}

async function legacy(db, address, tick, block, action){
    const credits = await db.getAddressCreditDebit('credits', address, null, block, action, tick);
    const debits = await db.getAddressCreditDebit('debits', address, null, block, action, tick);
    let balances = {};
    for(const tickId in credits)
        balances[tickId] = util.bcsub(credits[tickId], debits[tickId] || 0, SCALE);
    return balances;
}

function consensus(db, epoch, fn){
    return txEpochStore.run({ owner: db, epoch, consensus: true }, fn);
}

describe('one-block address balance history cache', function () {
    it('matches the unchanged full-history fold across randomized ledger effects', async function () {
        const random = rng(1226);
        const decimals = [0, 8, 18];
        const kinds = ['send', 'escrow', 'release', 'refund', 'sweep', 'bridge',
            'fee', 'controller-guard', 'nested-contract-send'];
        const events = [];
        let action = 1;
        for(let i = 0; i < 900; i++){
            const address = 1 + Math.floor(random() * 24);
            const tick = 1 + Math.floor(random() * decimals.length);
            const block = 1 + Math.floor(i / 45);
            const kind = kinds[Math.floor(random() * kinds.length)];
            const value = amount(random, decimals[tick - 1]);
            if(kind === 'escrow'){
                events.push({ table: 'debits', address, tick, block, action, amount: value, kind });
                events.push({ table: 'escrows', address, tick, block, action, amount: value, kind });
            } else if(kind === 'release' || kind === 'refund'){
                events.push({ table: 'credits', address, tick, block, action, amount: value, kind });
                events.push({ table: 'escrows', address, tick, block, action, amount: decimal(-atom(value)), kind });
            } else {
                const table = random() < 0.48 ? 'credits' : 'debits';
                events.push({ table, address, tick, block, action, amount: value, kind });
            }
            action++;
        }
        assert.deepStrictEqual([...new Set(events.map(row => row.kind))].sort(), kinds.slice().sort());
        assert.deepStrictEqual([...new Set(events.map(row => decimals[row.tick - 1]))].sort((a, b) => a - b), decimals);
        // A failed batch part writes no ledger row, exactly as the legacy reader observes it.
        const db = makeDb(events);
        await consensus(db, 1, async () => {
            const currentBounds = [...new Set(events.filter(row => row.block === 20)
                .map(row => row.action))];
            for(const address of [1, 2, 7, 13, 24]){
                for(const tick of [null, 1, 2, 3]){
                    for(const bound of [action, ...currentBounds]){
                        const expected = await legacy(db, address, tick, 20, bound);
                        const actual = await db.getAddressBalances(address, tick, 20, bound);
                        assert.deepStrictEqual(plain(actual), plain(expected));
                    }
                }
            }

            // Exercise every action bound with its block, every block-only bound,
            // and action bounds that point inside earlier blocks while block 20 is open.
            for(const row of events){
                const expected = await legacy(db, 7, null, row.block, row.action);
                const actual = await db.getAddressBalances(7, null, row.block, row.action);
                assert.deepStrictEqual(plain(actual), plain(expected));
            }
            for(let block = 1; block <= 21; block++){
                const expected = await legacy(db, 7, null, block, null);
                const actual = await db.getAddressBalances(7, null, block, null);
                assert.deepStrictEqual(plain(actual), plain(expected));
            }
            for(const bound of [0, 1, 45, 46, 450, 855]){
                const expected = await legacy(db, 7, null, 20, bound);
                const actual = await db.getAddressBalances(7, null, 20, bound);
                assert.deepStrictEqual(plain(actual), plain(expected));
            }
        });
        assert.ok(db.queryLog.some(q => q.sql.includes('m.action_index>=?')),
            'the optimized current-action path was not exercised');
        assert.ok(db.legacyLog.some(q => Number(q.action) < db._currentBlockFirstActionIndex),
            'earlier action bounds did not exercise the unchanged fallback');
    });

    it('reads earlier history once for 50 same-address sends and current rows every time', async function () {
        const events = [{ table: 'credits', address: 9, tick: 1, block: 2, action: 2, amount: '100' }];
        for(let i = 0; i < 50; i++)
            events.push({ table: 'debits', address: 9, tick: 1, block: 20, action: 100 + i, amount: '1' });
        const db = makeDb(events);
        await consensus(db, 1, async () => {
            for(let i = 0; i < 50; i++){
                const got = await db.getAddressBalances(9, null, 20, 100 + i);
                assert.strictEqual(plain(got)['1'], String(100 - i));
            }
        });
        assert.strictEqual(db.queryLog.filter(q => !q.sql.includes('m.action_index>=?')).length, 1);
        assert.strictEqual(db.queryLog.filter(q => q.sql.includes('m.action_index>=?')).length, 50);

        const unchanged = makeDb(events);
        for(let i = 0; i < 50; i++) await legacy(unchanged, 9, null, 20, 100 + i);
        assert.strictEqual(unchanged.legacyLog.length, 100,
            'unchanged code re-reads both full-history sides for every send');
    });

    it('falls back for action bounds inside an earlier block', async function () {
        const events = [
            { table: 'credits', address: 1, tick: 1, block: 10, action: 100, amount: '7' },
            { table: 'credits', address: 1, tick: 1, block: 20, action: 700, amount: '11' },
            { table: 'credits', address: 1, tick: 1, block: 30, action: 800, amount: '1' },
        ];
        const db = makeDb(events, { firstAction: 800 });
        db.blockIndex = 30;
        await consensus(db, 1, async () => {
            assert.deepStrictEqual(plain(await db.getAddressBalances(1, null, 30, 500)), { '1': '7' });
            assert.deepStrictEqual(plain(await db.getAddressBalances(1, null, 30, 0)), {});
            assert.deepStrictEqual(plain(await db.getAddressBalances(1, null, 30, 801)), { '1': '19' });
        });
        assert.strictEqual(db.queryLog.length, 2,
            'only the valid current action bound may use the split reader');
        assert.strictEqual(db.legacyLog.length, 4);
    });

    it('counts only the address range for ordinary and busy senders early and late', async function () {
        const events = [];
        for(let action = 1; action <= 31188; action++) events.push({
            table: action % 2 ? 'credits' : 'debits', address: 9, tick: 1,
            block: 1 + Math.floor(action / 2000), action, amount: '1'
        });
        for(let action = 40000; action < 40018; action++) events.push({
            table: 'credits', address: 10, tick: 1, block: 19, action, amount: '1'
        });
        for(let offset = 0; offset < 3600; offset++) events.push({
            table: 'credits', address: 1000 + offset, tick: 1, block: 20,
            action: 50000 + offset, amount: '1'
        });
        events.push({ table: 'debits', address: 9, tick: 1, block: 20, action: 50010, amount: '1' });
        events.push({ table: 'debits', address: 10, tick: 1, block: 20, action: 50020, amount: '1' });

        const db = makeDb(events, { firstAction: 50000 });
        await consensus(db, 1, async () => {
            await db.getAddressBalances(9, null, 20, 50000);
            await db.getAddressBalances(9, null, 20, 53600);
            await db.getAddressBalances(10, null, 20, 50000);
            await db.getAddressBalances(10, null, 20, 53600);
        });

        const history = db.queryLog.filter(q => !q.sql.includes('m.action_index>=?'));
        const current = db.queryLog.filter(q => q.sql.includes('m.action_index>=?'));
        assert.deepStrictEqual(history.map(q => [q.args[0], q.rowsRead]), [[9, 31188], [10, 18]]);
        assert.deepStrictEqual(current.map(q => [q.args[0], q.rowsRead]),
            [[9, 0], [9, 1], [10, 0], [10, 1]]);
        assert.strictEqual(db.queryLog.length, 6);
    });

    it('re-reads current rows after undo and drops the base on retry, rollback context and restart', async function () {
        const events = [
            { table: 'credits', address: 4, tick: 2, block: 3, action: 3, amount: '10' },
            { table: 'debits', address: 4, tick: 2, block: 20, action: 30, amount: '4' },
        ];
        const db = makeDb(events);
        await consensus(db, 1, async () => {
            assert.deepStrictEqual(plain(await db.getAddressBalances(4, null, 20, 31)), { '2': '6' });
            events.pop();
            assert.deepStrictEqual(plain(await db.getAddressBalances(4, null, 20, 31)), { '2': '10' });
        });
        db._vmSnapshotMemo = new Map();
        await consensus(db, 2, async () => {
            assert.deepStrictEqual(plain(await db.getAddressBalances(4, null, 20, 31)), { '2': '10' });
        });
        const before = db.queryLog.length;
        await db.getAddressBalances(4, null, 20, 31);
        assert.strictEqual(db.queryLog.length, before, 'rollback/API path uses unchanged reader stubs');

        const restarted = makeDb(events);
        await consensus(restarted, 1, () => restarted.getAddressBalances(4, null, 20, 31));
        assert.strictEqual(restarted.queryLog.filter(q => !q.sql.includes('m.action_index>=?')).length, 1);
    });

    it('applies a legacy backdated refund to the kept base without a second history read', async function () {
        const events = [
            { table: 'credits', address: 5, tick: 3, block: 2, action: 2, amount: '7' },
        ];
        const db = makeDb(events, { firstAction: 100 });
        await consensus(db, 1, async () => {
            assert.deepStrictEqual(plain(await db.getAddressBalances(5, null, 20, 100)), { '3': '7' });
            events[0].amount = '9';
            cache.noteAddressBalanceLedgerChange(db, 'credits', 5, 3, '2', 2);
            assert.deepStrictEqual(plain(await db.getAddressBalances(5, null, 20, 100)), { '3': '9' });
            events.push({ table: 'credits', address: 5, tick: 3, block: 8, action: 8, amount: '2' });
            cache.noteAddressBalanceLedgerChange(db, 'credits', 5, 3, '2', 8);
            assert.deepStrictEqual(plain(await db.getAddressBalances(5, null, 20, 100)), { '3': '11' });

            events.push({ table: 'debits', address: 5, tick: 3, block: 20, action: 101, amount: '1' });
            cache.noteAddressBalanceLedgerChange(db, 'debits', 5, 3, '1', 101);
            assert.deepStrictEqual(plain(await db.getAddressBalances(5, null, 20, 102)), { '3': '10' });
        });
        assert.strictEqual(db.queryLog.filter(q => !q.sql.includes('m.action_index>=?')).length, 1);
    });

    it('covers unbounded live EXECUTE settlement but leaves explicit block-only reads unchanged', async function () {
        const events = [
            { table: 'credits', address: 8, tick: 1, block: 2, action: 2, amount: '12' },
            { table: 'debits', address: 8, tick: 1, block: 20, action: 40, amount: '3' },
        ];
        const db = makeDb(events);
        await consensus(db, 1, async () => {
            assert.deepStrictEqual(plain(await db.getAddressBalances(8)), { '1': '9' });
            const before = db.queryLog.length;
            assert.deepStrictEqual(plain(await db.getAddressBalances(8, null, 20)), { '1': '12' });
            assert.strictEqual(db.queryLog.length, before,
                'explicit block-only shape stays on the unchanged reader');
        });
        assert.strictEqual(db.queryLog.filter(q => !q.sql.includes('m.action_index>=?')).length, 1);
        assert.strictEqual(db.queryLog.filter(q => q.sql.includes('m.action_index>=?')).length, 1);
    });

    it('retains 65-token history and keeps hot addresses through 513-sender churn', async function () {
        const events = [];
        for(let tick = 1; tick <= 65; tick++)
            events.push({ table: 'credits', address: 6, tick, block: 1, action: tick, amount: '1' });
        for(let address = 1000; address < 1513; address++)
            events.push({ table: 'credits', address, tick: 1, block: 1, action: address, amount: '1' });
        const db = makeDb(events, { firstAction: 2000 });
        await consensus(db, 1, async () => {
            for(let address = 1000; address < 1513; address++){
                const hot = await db.getAddressBalances(6, null, 20, 2000);
                assert.strictEqual(Object.keys(hot).length, 65);
                await db.getAddressBalances(address, null, 20, 2000);
            }
            await db.getAddressBalances(6, null, 20, 2000);
            await db.getAddressBalances(1000, null, 20, 2000);
        });
        const historyReads = db.queryLog.filter(q => !q.sql.includes('m.action_index>=?'));
        assert.strictEqual(historyReads.filter(q => q.args[0] === 6).length, 1,
            'the 65-token hot address must remain retained');
        assert.strictEqual(historyReads.filter(q => q.args[0] === 1000).length, 2,
            'new retained amounts must replace the oldest cold entry');
        assert.strictEqual(historyReads.length, 515);
        assert.strictEqual(cache.MAX_KEPT_AMOUNTS, 512);
    });

    it('retains a 513-token newest entry through cheap-address churn', async function () {
        const events = [];
        for(let tick = 1; tick <= 513; tick++)
            events.push({ table: 'credits', address: 6, tick, block: 1, action: tick, amount: '1' });
        for(let address = 1000; address < 1513; address++)
            events.push({ table: 'credits', address, tick: 1, block: 1, action: address, amount: '1' });
        const db = makeDb(events, { firstAction: 2000 });
        await consensus(db, 1, async () => {
            assert.strictEqual(Object.keys(await db.getAddressBalances(6, null, 20, 2000)).length, 513);
            for(let address = 1000; address < 1513; address++)
                await db.getAddressBalances(address, null, 20, 2000);
            assert.strictEqual(Object.keys(await db.getAddressBalances(6, null, 20, 2000)).length, 513);
        });
        const historyReads = db.queryLog.filter(q => !q.sql.includes('m.action_index>=?'));
        assert.strictEqual(historyReads.filter(q => q.args[0] === 6).length, 1,
            'cheap address churn must not evict the retained wide address');
        assert.strictEqual(cache.MAX_SINGLE_ENTRY_AMOUNTS, 65536);
    });

    it('does not retain one entry past the hard amount bound', async function () {
        assert.strictEqual(cache.MAX_SINGLE_ENTRY_AMOUNTS, 65536);
        const events = [];
        for(let tick = 1; tick <= cache.MAX_SINGLE_ENTRY_AMOUNTS + 1; tick++)
            events.push({ table: 'credits', address: 6, tick, block: 1, action: tick, amount: '1' });
        const db = makeDb(events, { firstAction: 100000 });
        await consensus(db, 1, async () => {
            await db.getAddressBalances(6, null, 20, 100000);
            await db.getAddressBalances(6, null, 20, 100000);
        });
        const historyReads = db.queryLog.filter(q => !q.sql.includes('m.action_index>=?'));
        assert.deepStrictEqual(historyReads.map(q => q.rowsRead), [65537, 65537]);
    });

    it('uses address action ranges without an index hint and never enables the memo for a dry run', async function () {
        const db = makeDb([{ table: 'credits', address: 3, tick: 1, block: 1, action: 1, amount: '2' }]);
        await consensus(db, 1, () => db.getAddressBalances(3, 1, 20, 50));
        const current = db.queryLog.find(q => q.sql.includes('m.action_index>=?')).sql;
        assert.match(current, /m[.]address_id=[?] AND m[.]action_index>=[?] AND m[.]action_index<[?]/);
        assert.doesNotMatch(current, /\bactions\b|\bFORCE\s+INDEX\b|\bSTRAIGHT_JOIN\b/i);
        const earlier = db.queryLog.find(q => !q.sql.includes('m.action_index>=?')).sql;
        assert.match(earlier, /m[.]address_id=[?] AND m[.]action_index<[?]/);
        assert.doesNotMatch(earlier, /\bactions\b|\bFORCE\s+INDEX\b/i);

        const dry = makeDb([]);
        await txEpochStore.run({ owner: dry, epoch: 1, consensus: false },
            () => dry.getAddressBalances(3, 1, 20, 50));
        assert.strictEqual(dry.queryLog.length, 0);
    });

    it('falls back to the unchanged reader when a grouped amount is non-canonical', async function () {
        const db = makeDb([{ table: 'credits', address: 7, tick: 1, block: 1, action: 1, amount: '3' }]);
        const original = db.doQuery;
        db.doQuery = async function(sql, args){
            const rows = await original.call(this, sql, args);
            if(!sql.includes('m.action_index>=?') && rows[0]) rows[0].non_canonical = 1;
            return rows;
        };
        await consensus(db, 1, async () => {
            assert.deepStrictEqual(plain(await db.getAddressBalances(7, null, 20, 50)), { '1': '3' });
        });
        assert.strictEqual(db.queryLog.filter(q => !q.sql.includes('m.action_index>=?')).length, 1,
            'the optimized read must be attempted before its non-canonical fallback');
        assert.strictEqual(db.legacyLog.length, 2);
    });
});
