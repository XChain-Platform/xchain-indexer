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
 * Block-scoped state-tree reads and writes are batched without changing
 * commitment roots, proofs, or content-addressed rows.
 ********************************************************************/

'use strict';

const assert = require('assert');
const M = require('../../../src/consensus/merkle.js');
const SC = require('../../../src/state_commitment/index.js');

const KEY_COUNTS = [500, 2500];
const FIXTURE_KEYS = 2500;

function keyFor(i){ return M.sha256(Buffer.from('block-node-write:' + i, 'utf8')); }
function leafFor(i, version){ return M.toHex(M.amountLeaf(String(i + 1 + version * 10000) + '.00000000')); }

class RecordingNodeDb {
    constructor(rows){
        this.rows = rows ? new Map(rows) : new Map();
        this.statements = [];
    }
    select(sql, args){
        this.statements.push({ kind: 'SELECT', sql, args: args.slice() });
        if(/node_hash=\?/.test(sql)){
            const row = this.rows.get(args[0]);
            return row ? [{ left_hash: row.left_hash, right_hash: row.right_hash }] : [];
        }
        return args.flatMap(hash => {
            const row = this.rows.get(hash);
            return row ? [{ node_hash: hash, left_hash: row.left_hash, right_hash: row.right_hash }] : [];
        });
    }
    insert(args){
        this.statements.push({ kind: 'INSERT', args: args.slice() });
        for(let i = 0; i < args.length; i += 3){
            if(!this.rows.has(args[i]))
                this.rows.set(args[i], { left_hash: args[i + 1], right_hash: args[i + 2] });
        }
        return [];
    }
    async doQueryStrict(sql, args){
        return /^SELECT /.test(sql) ? this.select(sql, args) : this.insert(args);
    }
}

function updates(count, version, order){
    const values = Array.from({ length: count }, (_, i) => ({ key: keyFor(i), leaf: leafFor(i, version) }));
    return order ? order.map(i => values[i]) : values;
}

async function eagerPass(store, root, changes){
    const smt = new SC.PersistentSMT(store);
    for(const change of changes) root = await smt.update(root, change.key, change.leaf);
    return { smt, root };
}

async function bufferedPass(db, root, changes, opts){
    const held = new SC.BlockNodeStore(new SC.DbNodeStore(db), opts);
    const smt = new SC.PersistentSMT(held);
    root = await SC.applySmtUpdates(smt, root, changes);
    await held.flush();
    return { held, smt, root };
}

function statementCounts(db){
    const selects = db.statements.filter(call => call.kind === 'SELECT').length;
    const inserts = db.statements.filter(call => call.kind === 'INSERT').length;
    const pointSelects = db.statements.filter(call => call.kind === 'SELECT' && /node_hash=\?/.test(call.sql)).length;
    return { selects, pointSelects, inserts, total: selects + inserts };
}

describe('stateCommitment: block-scoped node IO @regression', function(){
    this.timeout(300000);

    it('counts all statements at two key counts from empty and established trees', async function(){
        const established = new SC.MemoryNodeStore();
        const prior = await eagerPass(established, SC.EMPTY_ROOT_HEX, updates(FIXTURE_KEYS, 0));
        const measurements = [];
        let sawPartialInsert = false;

        for(const keyCount of KEY_COUNTS){
            for(const shape of ['empty', 'established']){
                const db = new RecordingNodeDb(shape === 'empty' ? null : established.map);
                const root = shape === 'empty' ? SC.EMPTY_ROOT_HEX : prior.root;
                const pass = await bufferedPass(db, root, updates(keyCount, shape === 'empty' ? 0 : 1));
                const counts = statementCounts(db);
                const groups = Math.ceil(keyCount / SC.BLOCK_NODE_READ_GROUP);
                assert.ok(counts.selects <= groups * M.SMT_DEPTH,
                    shape + ' ' + keyCount + ' keys issued ' + counts.selects + ' SELECTs');
                assert.strictEqual(counts.pointSelects, 0,
                    shape + ' ' + keyCount + ' keys issued point SELECTs');
                assert.strictEqual(counts.total, db.statements.length);
                assert.ok(counts.inserts > 0, shape + ' run did not count INSERTs');
                const insertCalls = db.statements.filter(call => call.kind === 'INSERT');
                for(const call of insertCalls){
                    const hashes = call.args.filter((unused, i) => i % 3 === 0);
                    assert.deepStrictEqual(hashes, hashes.slice().sort(), 'INSERT batch was not hash-sorted');
                    assert.ok(hashes.length <= SC.BLOCK_NODE_PUT_CHUNK, 'INSERT exceeded the row cap');
                    if(hashes.length < SC.BLOCK_NODE_PUT_CHUNK) sawPartialInsert = true;
                }
                assert.strictEqual(pass.held.held.size, 0, 'final flush left held rows behind');
                measurements.push({ shape, keyCount, ...counts });
            }
        }

        assert.ok(sawPartialInsert, 'the final partial INSERT batch was not flushed');
        assert.strictEqual(measurements.find(m => m.shape === 'empty' && m.keyCount === 500).selects, 0,
            'EMPTY constants must be answered without a SELECT');
        process.stdout.write('block node statement counts ' + JSON.stringify(measurements) + '\n');
    });
});

describe('stateCommitment: block-scoped node IO @regression', function(){
    this.timeout(300000);

    it('matches the eager writer over 2,500 keys across two established blocks', async function(){
        const eagerStore = new SC.MemoryNodeStore();
        const prior = await eagerPass(eagerStore, SC.EMPTY_ROOT_HEX, updates(FIXTURE_KEYS, 0));
        const db = new RecordingNodeDb(eagerStore.map);
        const first = updates(FIXTURE_KEYS, 1);
        const order = Array.from({ length: FIXTURE_KEYS }, (_, i) => (i * 977) % FIXTURE_KEYS);
        const second = updates(FIXTURE_KEYS, 2, order);

        const eager1 = await eagerPass(eagerStore, prior.root, first);
        const held1 = await bufferedPass(db, prior.root, first);
        const eager2 = await eagerPass(eagerStore, eager1.root, second);
        const held2 = await bufferedPass(db, held1.root, second);

        assert.strictEqual(held1.root, eager1.root, 'first block root changed');
        assert.strictEqual(held2.root, eager2.root, 'second block root changed');
        const keys = Array.from({ length: FIXTURE_KEYS }, (_, i) => keyFor(i));
        assert.deepStrictEqual(await held2.smt.proveMany(held2.root, keys),
            await eager2.smt.proveMany(eager2.root, keys), 'proof bytes changed');
        assert.deepStrictEqual(db.rows, eagerStore.map, 'stored rows changed');
    });

    it('flushes a capped full build several times and matches the eager writer', async function(){
        const entries = updates(500, 0).map(change => [M.toHex(change.key), change.leaf]);
        const eagerStore = new SC.MemoryNodeStore();
        const eager = new SC.PersistentSMT(eagerStore);
        const expectedRoot = await eager.buildFull(entries);
        const stored = new SC.MemoryNodeStore();
        const held = new SC.BlockNodeStore(stored, { heldMax: 1000 });
        const actualRoot = await new SC.PersistentSMT(held).buildFull(entries);
        await held.flush();

        assert.ok(held.flushCount > 2, 'small held cap did not force several flushes');
        assert.strictEqual(actualRoot, expectedRoot, 'held-row flush moved the full-build root');
        assert.deepStrictEqual(stored.map, eagerStore.map, 'held-row flush changed full-build rows');
    });
});
