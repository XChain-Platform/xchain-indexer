/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 **********************************************************************
 * Escrow locked-leaf block application groups journal and SMT reads without
 * changing update order, roots, or content-addressed node rows.
 ********************************************************************/

'use strict';

const assert = require('assert');
const M = require('../../../src/consensus/merkle.js');
const ESC = require('../../../src/consensus/escrow_leaf_subtree.js');
const SC = require('../../../src/state_commitment/index.js');

const CHAIN = 'BTC';
const NETWORK = 'regtest';

function keyText(address, tick){ return address + '\x01' + tick; }

class JournalDb {
    constructor(){
        this.rows = [];
        this.nextId = 1;
        this.journalStatements = [];
        this.batchSizes = [];
    }
    write(blockIndex, address, tick, amount){
        this.rows.push({ id: this.nextId++, block_index: blockIndex,
            address, tick, locked_amount: amount });
    }
    rollbackTo(height){ this.rows = this.rows.filter(row => row.block_index < height); }
    async doQueryStrict(sql, args){
        if(sql.indexOf('escrow_leaf_journal') === -1)
            throw new Error('unexpected query: ' + sql.slice(0, 80));
        this.journalStatements.push({ sql, args: args.slice() });
        if(sql.indexOf('SELECT DISTINCT') === 0){
            const seen = new Map();
            for(const row of this.rows){
                if(row.block_index !== args[0]) continue;
                seen.set(keyText(row.address, row.tick), { address: row.address, tick: row.tick });
            }
            return Array.from(seen.values());
        }
        if(sql.indexOf('wanted_ordinal') !== -1){
            const out = [];
            this.batchSizes.push(args.length / 2);
            for(let i = 0; i < args.length; i += 2){
                const ordinal = i / 2;
                const address = args[i];
                const tick = args[i + 1];
                let best = null;
                for(const row of this.rows){
                    if(row.address === address && row.tick === tick && (!best || row.id > best.id)) best = row;
                }
                out.push({ wanted_ordinal: ordinal,
                    locked_amount: best ? best.locked_amount : null });
            }
            return out;
        }
        if(sql.indexOf('ORDER BY j.id DESC LIMIT 1') !== -1){
            let best = null;
            for(const row of this.rows){
                if(row.address !== args[0] || row.tick !== args[1]) continue;
                if(args.length === 3 && row.block_index > args[2]) continue;
                if(!best || row.id > best.id) best = row;
            }
            return best ? [{ locked_amount: best.locked_amount }] : [];
        }
        throw new Error('unhandled journal query: ' + sql.slice(0, 100));
    }
}

async function legacyApply(db, smt, root, blockIndex){
    for(const touched of await ESC.touchedEscrowKeys(db, blockIndex)){
        const amount = await ESC.latestLockedAmount(db, touched.address, touched.tick);
        root = await smt.update(root,
            M.escrowKey(CHAIN, NETWORK, touched.address, touched.tick), ESC.escrowLeaf(amount));
    }
    return root;
}

async function groupedApply(db, baseStore, root, blockIndex){
    const held = new SC.BlockNodeStore(baseStore);
    const smt = new SC.PersistentSMT(held, { nodeCacheMax: 0 });
    root = await ESC.applyEscrowLeaves(
        db, smt, root, CHAIN, NETWORK, blockIndex, SC.applySmtUpdates);
    await held.flush();
    return root;
}

function assertStoresEqual(actual, expected, context){
    assert.strictEqual(actual.map.size, expected.map.size, context + ': node count');
    for(const [hash, row] of expected.map)
        assert.deepStrictEqual(actual.map.get(hash), row, context + ': node ' + hash);
}

class ModelSmt {
    constructor(){
        this.store = {
            groups: [],
            async prefetchPaths(root, keys){ this.groups.push({ root, count: keys.length }); },
            clearPrefetched(){}
        };
        this.leaves = new Map();
        this.nodes = new Map();
        this.updates = 0;
    }
    async update(root, key, leaf){
        const keyHex = M.toHex(key);
        if(leaf == null) this.leaves.delete(keyHex); else this.leaves.set(keyHex, leaf);
        const next = M.toHex(M.sha256(Buffer.from(root + '\x00' + keyHex + '\x00' + String(leaf))));
        this.nodes.set(next, { prior: root, key: keyHex, leaf });
        this.updates++;
        return next;
    }
}

function fillBlock(db, blockIndex, count){
    for(let i = 0; i < count; i++)
        db.write(blockIndex, '1GroupedLocker' + String(i).padStart(6, '0'), 'T' + (i % 7), String(i + 1));
}

describe('escrow locked leaves: grouped block IO @regression', function(){
    this.timeout(300000);

    it('counts journal and SMT read groups at 10 and 1,000 changed addresses', async function(){
        const measurements = [];
        for(const count of [10, 1000]){
            const db = new JournalDb();
            fillBlock(db, 100, count);
            const smt = new ModelSmt();
            await ESC.applyEscrowLeaves(
                db, smt, SC.EMPTY_ROOT_HEX, CHAIN, NETWORK, 100, SC.applySmtUpdates);
            const expectedGroups = Math.ceil(count / SC.BLOCK_NODE_READ_GROUP);
            assert.strictEqual(db.journalStatements.length, 1 + expectedGroups,
                count + ' keys must use one touched read plus grouped amount reads');
            assert.deepStrictEqual(db.batchSizes, Array(expectedGroups).fill(0).map((unused, i) =>
                Math.min(SC.BLOCK_NODE_READ_GROUP, count - i * SC.BLOCK_NODE_READ_GROUP)));
            assert.deepStrictEqual(smt.store.groups.map(group => group.count), db.batchSizes,
                'journal and SMT group boundaries must agree');
            measurements.push({ addresses: count, statements: db.journalStatements.length,
                smtReadGroups: smt.store.groups.length });
        }
        process.stdout.write('escrow grouped statement counts ' + JSON.stringify(measurements) + '\n');
    });

    it('bounds the 20,000-address working set and never widens a read group', async function(){
        const db = new JournalDb();
        fillBlock(db, 200, 20000);
        const before = process.memoryUsage().heapUsed;
        const smt = new ModelSmt();
        await ESC.applyEscrowLeaves(
            db, smt, SC.EMPTY_ROOT_HEX, CHAIN, NETWORK, 200, SC.applySmtUpdates);
        const heapDelta = Math.max(0, process.memoryUsage().heapUsed - before);
        assert.strictEqual(smt.updates, 20000);
        assert.strictEqual(smt.store.groups.length, 40);
        assert.ok(smt.store.groups.every(group => group.count <= SC.BLOCK_NODE_READ_GROUP));
        assert.ok(db.batchSizes.every(size => size <= SC.BLOCK_NODE_READ_GROUP));
        assert.ok(heapDelta < 128 * 1024 * 1024,
            '20,000 changes retained more than 128 MiB: ' + heapDelta);
        process.stdout.write('escrow 20000-address heap delta bytes ' + heapDelta + '\n');
    });

    it('uses the same groups for the shadow thread spendable updates', async function(){
        const db = new JournalDb();
        const original = db.doQueryStrict.bind(db);
        db.doQueryStrict = async function(sql, args){
            if(sql.indexOf('balances_root_escrow_shadow') !== -1)
                return [{ r: SC.EMPTY_ROOT_HEX }];
            return original(sql, args);
        };
        const smt = new ModelSmt();
        const updates = Array.from({ length: 1000 }, (unused, i) => ({
            key: M.balanceKey(CHAIN, NETWORK, '1ShadowLocker' + i, 'T'),
            leaf: ESC.escrowLeaf(String(i + 1))
        }));
        await ESC.resolveShadowBalancesRoot(db, smt, CHAIN, NETWORK, 300, updates,
            async () => { throw new Error('must thread'); }, SC.applySmtUpdates);
        assert.deepStrictEqual(smt.store.groups.map(group => group.count), [500, 500]);
    });
});

describe('escrow locked leaves: grouped legacy equivalence @regression', function(){
    this.timeout(300000);

    it('matches legacy roots and stored nodes after every randomized block, restart, rollback, and replay', async function(){
        const oldDb = new JournalDb();
        const newDb = new JournalDb();
        const oldStore = new SC.MemoryNodeStore();
        const newStore = new SC.MemoryNodeStore();
        let oldSmt = new SC.PersistentSMT(oldStore, { nodeCacheMax: 0 });
        let oldRoot = SC.EMPTY_ROOT_HEX;
        let newRoot = SC.EMPTY_ROOT_HEX;
        const roots = [];
        const writes = [];
        let seed = 0x6d2b79f5;
        const random = () => {
            seed = (Math.imul(seed ^ (seed >>> 15), 1 | seed) + 0x6d2b79f5) | 0;
            seed ^= seed + Math.imul(seed ^ (seed >>> 7), 61 | seed);
            return ((seed ^ (seed >>> 14)) >>> 0) / 4294967296;
        };

        for(let block = 1; block <= 256; block++){
            const blockWrites = [];
            const changes = block % 31 === 0 ? 0 : 1 + Math.floor(random() * 3);
            for(let i = 0; i < changes; i++){
                const address = '1RandomLocker' + Math.floor(random() * 24);
                const tick = 'TOKEN' + Math.floor(random() * 5);
                const mode = Math.floor(random() * 5);
                const amount = mode === 0 ? '0' : (mode === 1 ? null :
                    (mode === 2 ? String(1 + Math.floor(random() * 1000)) + '.000000000000000001' :
                    String(1 + Math.floor(random() * 1000000))));
                blockWrites.push([address, tick, amount]);
                oldDb.write(block, address, tick, amount);
                newDb.write(block, address, tick, amount);
                if(block % 47 === 0 && i === 0){
                    const second = amount == null || amount === '0' ? '7' : '0';
                    blockWrites.push([address, tick, second]);
                    oldDb.write(block, address, tick, second);
                    newDb.write(block, address, tick, second);
                }
            }
            writes[block] = blockWrites;
            oldRoot = await legacyApply(oldDb, oldSmt, oldRoot, block);
            newRoot = await groupedApply(newDb, newStore, newRoot, block);
            assert.strictEqual(newRoot, oldRoot, 'root at block ' + block);
            assertStoresEqual(newStore, oldStore, 'block ' + block);
            roots[block] = oldRoot;
            if(block === 128) oldSmt = new SC.PersistentSMT(oldStore, { nodeCacheMax: 0 });
        }

        const rollbackHeight = 220;
        oldDb.rollbackTo(rollbackHeight);
        newDb.rollbackTo(rollbackHeight);
        oldRoot = roots[rollbackHeight - 1];
        newRoot = roots[rollbackHeight - 1];
        oldSmt = new SC.PersistentSMT(oldStore, { nodeCacheMax: 0 });
        for(let block = rollbackHeight; block <= 256; block++){
            for(const row of writes[block]){
                oldDb.write(block, row[0], row[1], row[2]);
                newDb.write(block, row[0], row[1], row[2]);
            }
            oldRoot = await legacyApply(oldDb, oldSmt, oldRoot, block);
            newRoot = await groupedApply(newDb, newStore, newRoot, block);
            assert.strictEqual(newRoot, oldRoot, 'replay root at block ' + block);
            assertStoresEqual(newStore, oldStore, 'replay block ' + block);
        }
        assert.ok(newDb.journalStatements.length < oldDb.journalStatements.length,
            'the equivalent path must actually use grouped journal reads');
        assert.ok(newDb.batchSizes.length > 0, 'the grouped amount reader was not reached');
        process.stdout.write('escrow persistent random blocks 256 plus 37 replay blocks, differences 0\n');
    });

    it('matches legacy ordering over 4,096 lightweight random blocks including empty blocks and long amounts', async function(){
        const oldDb = new JournalDb();
        const newDb = new JournalDb();
        const oldSmt = new ModelSmt();
        const newSmt = new ModelSmt();
        let oldRoot = SC.EMPTY_ROOT_HEX;
        let newRoot = SC.EMPTY_ROOT_HEX;
        let state = 0x12345678;
        const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0);
        for(let block = 1; block <= 4096; block++){
            const count = block % 29 === 0 ? 0 : next() % 4;
            for(let i = 0; i < count; i++){
                const address = '1SeriesLocker' + (next() % 100);
                const tick = 'COIN' + (next() % 9);
                const selector = next() % 6;
                const amount = selector === 0 ? null : selector === 1 ? '0' : selector === 2
                    ? '9'.repeat(40) + '.123456789012345678' : String(1 + next() % 1000000);
                oldDb.write(block, address, tick, amount);
                newDb.write(block, address, tick, amount);
                if(block % 101 === 0 && i === 0){
                    oldDb.write(block, address, tick, '3');
                    newDb.write(block, address, tick, '3');
                }
            }
            oldRoot = await legacyApply(oldDb, oldSmt, oldRoot, block);
            newRoot = await ESC.applyEscrowLeaves(
                newDb, newSmt, newRoot, CHAIN, NETWORK, block, SC.applySmtUpdates);
            assert.strictEqual(newRoot, oldRoot, 'model root at block ' + block);
            assert.deepStrictEqual(newSmt.leaves, oldSmt.leaves, 'leaves at block ' + block);
            assert.deepStrictEqual(newSmt.nodes, oldSmt.nodes, 'nodes at block ' + block);
        }
        assert.ok(newSmt.store.groups.length > 0,
            'the equivalent path must actually use grouped SMT reads');
        process.stdout.write('escrow lightweight random blocks 4096, differences 0\n');
    });
});
