'use strict';

const assert = require('assert');
const { performance } = require('perf_hooks');
const M = require('../../../src/consensus/merkle.js');
const SC = require('../../../src/state_commitment/index.js');

function keyFor(i){ return M.sha256(Buffer.from('xc-smt-bulk-proof:' + i, 'utf8')); }
function leafFor(i){ return M.toHex(M.amountLeaf(String(i + 1) + '.00000000')); }

class ReadCountingStore extends SC.MemoryNodeStore {
    constructor(){
        super();
        this.readCalls = 0;
        this.readHashes = 0;
    }
    async get(hash){
        this.readCalls++;
        this.readHashes++;
        return super.get(hash);
    }
    async getMany(hashes){
        this.readCalls++;
        this.readHashes += hashes.length;
        return super.getMany(hashes);
    }
}

async function apply(smt, count){
    let root = SC.EMPTY_ROOT_HEX;
    let root1000;
    for(let i = 0; i < count; i++){
        root = await smt.update(root, keyFor(i), leafFor(i));
        if(i === 999) root1000 = root;
    }
    return { root, root1000 };
}

async function applyRange(smt, root, start, end){
    for(let i = start; i < end; i++) root = await smt.update(root, keyFor(i), leafFor(i));
    return root;
}

async function timedPass(store, count){
    const started = performance.now();
    const smt = new SC.PersistentSMT(store, { nodeCacheMax: 10000 });
    const { root } = await apply(smt, count);
    await smt.proveMany(root, Array.from({ length: count }, (_, i) => keyFor(i)));
    return performance.now() - started;
}

describe('PersistentSMT.proveMany bounded work @regression', function(){
    this.timeout(300000);

    it('matches per-key proofs, preserves roots, and scales below the prior curve', async function(){
        const store = new ReadCountingStore();
        const cached = new SC.PersistentSMT(store, { nodeCacheMax: 10000 });
        const cached1000 = (await apply(cached, 1000)).root;
        const keys = Array.from({ length: 1000 }, (_, i) => keyFor(i));
        const before = store.readCalls;
        const bulk = await cached.proveMany(cached1000, keys);
        const bulkReadCalls = store.readCalls - before;
        assert.ok(bulkReadCalls <= M.SMT_DEPTH + 2,
            'bulk proof used ' + bulkReadCalls + ' store read calls');

        for(let i = 0; i < keys.length; i++){
            const single = await cached.prove(cached1000, keys[i]);
            assert.deepStrictEqual(bulk[i], single);
        }

        const cached4000 = await applyRange(cached, cached1000, 1000, 4000);
        const keys4000 = Array.from({ length: 4000 }, (_, i) => keyFor(i));
        const leaves4000 = Array.from({ length: 4000 }, (_, i) => leafFor(i));
        store.readCalls = 0;
        store.readHashes = 0;
        const expectedReader = new SC.PersistentSMT(store, { nodeCacheMax: 0 });
        const expectedBulk = await expectedReader.proveMany(cached4000, keys4000,
            { expectedLeaves: leaves4000 });
        assert.ok(store.readCalls <= M.SMT_DEPTH + 2,
            '4000 expected-leaf proofs used ' + store.readCalls + ' store read calls');
        assert.ok(store.readHashes < keys4000.length * 4,
            '4000 expected-leaf proofs fetched ' + store.readHashes + ' node rows');
        for(let i = 0; i < keys4000.length; i++)
            assert.deepStrictEqual(expectedBulk[i], await cached.prove(cached4000, keys4000[i]));

        const uncached = new SC.PersistentSMT(store, { nodeCacheMax: 0 });
        const uncachedRoots = await apply(uncached, 4000);
        assert.strictEqual(cached1000, uncachedRoots.root1000);
        assert.strictEqual(cached4000, uncachedRoots.root);

        await timedPass(store, 200);
        const shortMs = await timedPass(store, 1000);
        const longMs = await timedPass(store, 4000);
        assert.ok(longMs < shortMs * 6,
            '4000-key pass took ' + longMs.toFixed(1) + ' ms against ' +
            shortMs.toFixed(1) + ' ms for 1000 keys');
    });

    it('falls back to point reads when a decorated store has no getMany', async function(){
        const inner = new SC.MemoryNodeStore();
        const writer = new SC.PersistentSMT(inner);
        const { root } = await apply(writer, 3);
        let getCalls = 0;
        const decorated = {
            get: async hash => {
                getCalls++;
                return inner.get(hash);
            },
            put: (...args) => inner.put(...args)
        };
        const smt = new SC.PersistentSMT(decorated, { nodeCacheMax: 0 });
        const keys = [keyFor(0), keyFor(1), keyFor(2)];
        const proofs = await smt.proveMany(root, keys);

        assert.ok(getCalls > M.SMT_DEPTH);
        for(let i = 0; i < keys.length; i++)
            assert.deepStrictEqual(proofs[i], await writer.prove(root, keys[i]));
    });

    it('falls back to the stored path when the expected leaf differs', async function(){
        const store = new ReadCountingStore();
        const writer = new SC.PersistentSMT(store);
        const key = keyFor(0);
        const { root } = await apply(writer, 1);
        const expected = await writer.prove(root, key);
        store.readCalls = 0;

        const reader = new SC.PersistentSMT(store, { nodeCacheMax: 0 });
        const [actual] = await reader.proveMany(root, [key],
            { expectedLeaves: [leafFor(1)] });

        assert.strictEqual(store.readCalls, M.SMT_DEPTH);
        assert.deepStrictEqual(actual, expected);
    });
});
