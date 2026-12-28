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
 *
 * XCHAIN_ESC locked-balance leaf conformance (SPV sub-tree Stage B,
 * the escrow locked leaf).
 *
 * The load-bearing assertion is INERTNESS, and it matters more here than it did
 * for Stage A. Stage A lit a top-level slot that was EMPTY on every chain, so a
 * mistake there could only change a value nobody was committing. This leaf lives
 * inside balances_root, the one sub-root every deployed light client already
 * depends on, so any leakage below an armed height changes a root the whole fleet
 * is already comparing every block. The vectors below pin that the escrow leaf is
 * not merely gated but NOT REACHED while inert, on every chain and height.
 *
 * DELETE-ON-ZERO is the second focus, and it is BROADER than Stage A's tombstone
 * rule: a locked total legitimately reaches zero when an order fully fills, so
 * NULL and canonical zero must be the same answer (no leaf). Committing
 * leafHash(canonicalAmount('0')) instead forks the twins on the first fully
 * filled order, which is why the parent spec makes delete-on-zero normative.
 *
 * TWIN PAIR: this ENTRY file is kept BYTE-IDENTICAL with
 * xchain-sync/test/unit/escrow_leaf_subtree.test.js, apart from the src/<feature>/
 * depth of its own requires, and locked equal by the cross-repo loop in
 * rollback_coverage.test.js. The suite outgrew the file-length limit, so the
 * shadow-thread and strict-read blocks now sit beside it in
 * escrow_leaf_subtree.test/. Every part file there is in the twin registry too,
 * and the same rollback_coverage.test.js walks the whole directory on both sides,
 * so a part added, dropped or edited in one repo alone fails there;
 * reconcile-twins.sh copies the indexer half across.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const { siblingCheckout, skipOrFail } = require('../helpers/sibling_checkout.js');
const M   = require('../../src/consensus/merkle.js');
const SC  = require('../../src/state_commitment/index.js');
const SUB = require('../../src/consensus/gates/state_subtree_gate.js');
const ESC = require('../../src/consensus/escrow_leaf_subtree.js');
const gateRegistry = require('../../src/consensus/gate_registry.js');

const ESCROW_GATE = 'state_subtree_activation.ESCROW_LOCKED_LEAF_ACTIVATION';

const CHAIN = 'BTC', NETWORK = 'regtest';
const ADDR  = '1LockerAaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TICK  = 'XCHAIN';

// Fake db over the journal + the two index tables it joins. Rows are appended
// exactly as the source appends them: one per key whose total CHANGED in a block.
class FakeDb {
    constructor(){
        this.rows = []; this.nodes = new Map(); this.nextId = 1; this.journalQueries = 0;
        // Which reader each SQL string arrived through, plus fault injection.
        // Every journal read must be strict, because doQuery turns a
        // non-transactional fault into [], and [] is delete-on-zero here.
        this.softSql   = [];
        this.strictSql = [];
        this.failOn    = null;
    }
    write(blockIndex, address, tick, lockedAmount){
        this.rows.push({ id: this.nextId++, address: address, tick: tick,
                         locked_amount: lockedAmount, block_index: blockIndex });
    }
    rollbackTo(height){ this.rows = this.rows.filter(r => r.block_index < height); }
    smt(){
        const self = this;
        return new SC.PersistentSMT({
            async get(h){ return self.nodes.has(h) ? self.nodes.get(h) : null; },
            async put(h, l, r){ if(!self.nodes.has(h)) self.nodes.set(h, { left_hash: l, right_hash: r }); }
        });
    }
    // Two readers, deliberately not one method: the balances path around this
    // module legitimately uses doQuery, so recording which reader each SQL
    // string came through is what proves the journal reads went strict.
    async doQuery(sql, args){
        this.softSql.push(sql);
        return await this.run(sql, args);
    }
    async doQueryStrict(sql, args){
        this.strictSql.push(sql);
        return await this.run(sql, args);
    }
    async run(sql, args){
        if(this.failOn && sql.indexOf(this.failOn) !== -1)
            throw new Error('injected DB fault');
        if(sql.indexOf('escrow_leaf_journal') === -1) throw new Error('unexpected query: ' + sql.slice(0, 60));
        this.journalQueries++;
        if(sql.indexOf('SELECT DISTINCT') === 0){
            const seen = new Map();
            for(const r of this.rows)
                if(r.block_index === args[0])
                    seen.set(r.address + '' + r.tick, { address: r.address, tick: r.tick });
            return Array.from(seen.values());
        }
        if(sql.indexOf('wanted_ordinal') !== -1){
            const out = [];
            for(let i = 0; i < args.length; i += 2){
                let best = null;
                for(const r of this.rows){
                    if(r.address !== args[i] || r.tick !== args[i + 1]) continue;
                    if(!best || r.id > best.id) best = r;
                }
                out.push({ wanted_ordinal: i / 2,
                    locked_amount: best ? best.locked_amount : null });
            }
            return out;
        }
        if(sql.indexOf('ORDER BY j.id DESC LIMIT 1') !== -1){
            const bounded = (args.length === 3);
            let best = null;
            for(const r of this.rows){
                if(r.address !== args[0] || r.tick !== args[1]) continue;
                if(bounded && r.block_index > args[2]) continue;
                if(!best || r.id > best.id) best = r;
            }
            return best ? [{ locked_amount: best.locked_amount }] : [];
        }
        // Live set: MAX(id) per key, tombstones NOT filtered in SQL.
        const max = new Map();
        for(const r of this.rows){
            const k = r.address + '' + r.tick;
            const cur = max.get(k);
            if(!cur || r.id > cur.id) max.set(k, r);
        }
        return Array.from(max.values()).map(r => ({ address: r.address, tick: r.tick,
                                                    locked_amount: r.locked_amount }));
    }
}

async function armed(height, fn){
    const map = SUB.ESCROW_LOCKED_LEAF_ACTIVATION;
    const __k0 = CHAIN + ':' + NETWORK;
    const __hadPrior = Object.prototype.hasOwnProperty.call(map, __k0), __prior = map[__k0];
    map[CHAIN + ':' + NETWORK] = height;
    try { return await fn(); } finally {
        // RESTORE, never delete: a real armed height lives in this map now, and
        // deleting the key would disarm the chain for every later test in the
        // process (which is exactly how a green suite once hid a wrong answer).
        const __k = CHAIN + ':' + NETWORK;
        if(__hadPrior) map[__k] = __prior; else delete map[__k];
    }
}

describe('XCHAIN_ESC locked leaf: inertness @regression', function(){

    it('is inert on every chain, network and height EXCEPT the armed one', function(){
        // Was "ships inert everywhere", correct while the map was empty and replaced
        // rather than deleted the moment BTC:regtest armed, and pinned exactly so an
        // arming anywhere outside the set still fails.
        const expected =
            // All three testnet chains armed at genesis 2026-08-18 (pre-launch ruling:
            // every feature live on testnet), and all three mainnet chains at their key
            // collation heights (MR-61), each under its own <COIN>:mainnet key (the gate
            // reads no bare network key, so a bare one would be silently inert).
            { 'BTC:mainnet': 962500, 'LTC:mainnet': 3160000, 'DOGE:mainnet': 6335000,
              'BTC:regtest': 11200, 'BTC:testnet': 0, 'LTC:testnet': 0, 'DOGE:testnet': 0 };
        assert.deepStrictEqual(SUB.ESCROW_LOCKED_LEAF_ACTIVATION, expected);
        assert.deepStrictEqual(gateRegistry.get(ESCROW_GATE), expected);
        for(const coin of ['BTC', 'LTC', 'DOGE'])
            for(const network of ['mainnet', 'testnet', 'regtest'])
                for(const h of [0, 1, 958500, 962500, 6335000, 999999999]){
                    // Armed set: BTC:regtest from 11200, ALL THREE testnet chains from
                    // genesis and ALL THREE mainnet chains from their key collation heights.
                    // LTC and DOGE regtest stay off, and the sweep proves it.
                    const armed = (coin === 'BTC' && network === 'regtest' && h >= 11200)
                                  || network === 'testnet' || (network === 'mainnet' && h >= expected[coin + ':mainnet']);
                    assert.strictEqual(SUB.isEscrowLockedLeafActive(h, network, coin), armed,
                        coin + '/' + network + '@' + h);
                }
    });
});

// Same title, continued: the readability limit splits the block, not the suite.
describe('XCHAIN_ESC locked leaf: inertness @regression', function(){

    it('an inert chain issues ZERO journal queries from the full rebuild', async function(){
        // balances_root must keep its exact v1 leaf set below an armed height, and
        // the cheapest proof of that is that the journal is never even read.
        const db = new FakeDb();
        db.write(100, ADDR, TICK, '5');
        // BOTH readers are counted. The journal read is strict while the
        // credits/debits reads around it are not, so stubbing only doQuery would
        // make this pass by missing the very query it is counting.
        const count = async (sql) => {
            if(sql.indexOf('escrow_leaf_journal') !== -1){ db.journalQueries++; return []; }
            return [];                           // no credits/debits either
        };
        // BELOW the armed height, which is where "inert" now lives on this chain: the
        // height formerly read 999999999, which arming BTC:regtest at 11200 turned into an
        // ARMED height, so the test was asserting the opposite of its own name.
        const root = await SC.buildFullBalancesRoot(
            Object.assign(db, { doQuery: count, doQueryStrict: count }),
            CHAIN, NETWORK, 11199);
        assert.strictEqual(db.journalQueries, 0, 'inert chain must not read the journal');
        assert.strictEqual(root, SC.EMPTY_ROOT_HEX);
    });

    it('the ARMED height DOES read the journal (the gate really opened)', async function(){
        // The other half of the property above. Counting zero reads proves nothing about
        // the gate unless the armed side is shown to read, which is the same
        // positive-complement rule the Stage A arming had to learn.
        const db = new FakeDb();
        db.write(100, ADDR, TICK, '5');
        let journalQueries = 0;
        const count = async (sql) => {
            if(sql.indexOf('escrow_leaf_journal') !== -1){ journalQueries++; return []; }
            return [];
        };
        await SC.buildFullBalancesRoot(
            Object.assign(db, { doQuery: count, doQueryStrict: count }),
            CHAIN, NETWORK, 11200);
        assert.ok(journalQueries > 0, 'armed chain must read the journal at the armed height');
    });

    it('a full rebuild with NO height argument keeps the v1 leaf set (fail closed)', async function(){
        // The height is a new parameter; an un-updated caller must degrade to v1
        // rather than to "arm everywhere".
        const db = new FakeDb();
        const count = async (sql) => { if(sql.indexOf('escrow_leaf_journal') !== -1){ db.journalQueries++; } return []; };
        db.doQuery = count; db.doQueryStrict = count;
        await SC.buildFullBalancesRoot(db, CHAIN, NETWORK);
        assert.strictEqual(db.journalQueries, 0);
    });
});

describe('XCHAIN_ESC locked leaf: delete-on-zero @regression', function(){

    it('NULL, empty and canonical zero are all "no leaf"', function(){
        assert.strictEqual(ESC.escrowLeaf(null), null);
        assert.strictEqual(ESC.escrowLeaf(undefined), null);
        assert.strictEqual(ESC.escrowLeaf(''), null);
        assert.strictEqual(ESC.escrowLeaf('0'), null);
        assert.strictEqual(ESC.escrowLeaf('0.000000000000000000'), null);
    });

    it('a nonzero total is amountLeaf, the same encoding the spendable leaf uses', function(){
        assert.strictEqual(ESC.escrowLeaf('5'), M.toHex(M.amountLeaf('5')));
        // Same amount, different key domain: a client verifies both leaves the same
        // way, and XCHAIN_BAL absence proofs are unaffected by XCHAIN_ESC keys.
        assert.notStrictEqual(M.toHex(M.escrowKey(CHAIN, NETWORK, ADDR, TICK)),
                              M.toHex(M.balanceKey(CHAIN, NETWORK, ADDR, TICK)));
    });

    it('a fully filled order returns the tree to its pre-lock root', async function(){
        // THE delete-on-zero vector. If zero committed a leaf instead of deleting,
        // the twins would fork on the first fully filled order.
        const db = new FakeDb();
        const smt = db.smt();
        const before = SC.EMPTY_ROOT_HEX;
        db.write(100, ADDR, TICK, '5');
        const locked = await ESC.applyEscrowLeaves(db, smt, before, CHAIN, NETWORK, 100);
        assert.notStrictEqual(locked, before);
        db.write(101, ADDR, TICK, '0');
        const released = await ESC.applyEscrowLeaves(db, smt, locked, CHAIN, NETWORK, 101);
        assert.strictEqual(released, before, 'zero must DELETE the leaf, not commit leafHash("0")');
    });

    it('a negative total throws rather than committing (writer bug, not a state)', function(){
        // It would mean the writer released more than was locked, which is exactly
        // what the reconciliation invariant exists to catch. Halting beats committing.
        assert.throws(() => ESC.escrowLeaf('-1'), /non-canonical amount/);
    });
});

describe('XCHAIN_ESC locked leaf: journal reads @regression', function(){

    it('MAX(id) runs over releases too: a released lock stays released', async function(){
        const db = new FakeDb();
        db.write(100, ADDR, TICK, '5');
        db.write(101, ADDR, TICK, '9');
        db.write(102, ADDR, TICK, null);
        assert.strictEqual(await ESC.latestLockedAmount(db, ADDR, TICK), null);
        assert.deepStrictEqual(await ESC.liveEscrowLeaves(db), []);
    });

    it('as-of-height reads serve the value the checkpoint committed', async function(){
        // The requirement mutable order rows could not meet: a proof for a historical
        // checkpoint must not be served the tip value.
        const db = new FakeDb();
        db.write(100, ADDR, TICK, '5');
        db.write(150, ADDR, TICK, '2');
        assert.strictEqual(await ESC.latestLockedAmount(db, ADDR, TICK, 100), '5');
        assert.strictEqual(await ESC.latestLockedAmount(db, ADDR, TICK, 149), '5');
        assert.strictEqual(await ESC.latestLockedAmount(db, ADDR, TICK, 150), '2');
        assert.strictEqual(await ESC.latestLockedAmount(db, ADDR, TICK), '2');
    });
});

// Same title, continued: the readability limit splits the block, not the suite.
describe('XCHAIN_ESC locked leaf: journal reads @regression', function(){

    it('the touched set is per LOCKER, and only for blocks that changed a total', async function(){
        const db = new FakeDb();
        db.write(100, ADDR, TICK, '5');
        assert.deepStrictEqual(await ESC.touchedEscrowKeys(db, 100), [{ address: ADDR, tick: TICK }]);
        assert.deepStrictEqual(await ESC.touchedEscrowKeys(db, 101), [],
            'a block that changed no locked total touches nothing');
    });

    it('an orphaned journal row reverts with no repair pass', async function(){
        // Same structural property Stage A proved: rows >= the orphan height are
        // deleted with the roots rows, so the next block threads from a root that
        // never contained the orphaned value.
        const db = new FakeDb();
        const smt = db.smt();
        db.write(100, ADDR, TICK, '5');
        const at100 = await ESC.applyEscrowLeaves(db, smt, SC.EMPTY_ROOT_HEX, CHAIN, NETWORK, 100);
        db.write(101, ADDR, TICK, '7');
        const at101 = await ESC.applyEscrowLeaves(db, smt, at100, CHAIN, NETWORK, 101);
        assert.notStrictEqual(at101, at100);
        db.rollbackTo(101);
        const replay = await ESC.applyEscrowLeaves(db, smt, at100, CHAIN, NETWORK, 101);
        assert.strictEqual(replay, at100);
    });

    it('incremental application equals a full rebuild of the same live set', async function(){
        const db = new FakeDb();
        const other = '1LockerBbbbbbbbbbbbbbbbbbbbbbbbbbb';
        let root = SC.EMPTY_ROOT_HEX;
        const smt = db.smt();
        const schedule = { 100: [[ADDR, TICK, '5']], 101: [[other, TICK, '3']],
                           102: [[ADDR, TICK, '8']], 103: [[other, TICK, '0']] };
        for(let h = 100; h <= 103; h++){
            for(const w of (schedule[h] || [])) db.write(h, w[0], w[1], w[2]);
            root = await ESC.applyEscrowLeaves(db, smt, root, CHAIN, NETWORK, h);
        }
        let full = SC.EMPTY_ROOT_HEX;
        const smt2 = db.smt();
        for(const e of await ESC.liveEscrowLeaves(db))
            full = await smt2.update(full, M.escrowKey(CHAIN, NETWORK, e.address, e.tick), e.leaf);
        assert.strictEqual(root, full);
        assert.notStrictEqual(root, SC.EMPTY_ROOT_HEX);
    });
});

describe('XCHAIN_ESC locked leaf: arming moves balances_root @regression', function(){

    it('an armed height adds locked leaves the inert height does not have', async function(){
        const db = new FakeDb();
        db.write(500, ADDR, TICK, '5');
        const smt = db.smt();
        const inert = await ESC.applyEscrowLeaves(db, smt, SC.EMPTY_ROOT_HEX, CHAIN, NETWORK, 500);
        assert.notStrictEqual(inert, SC.EMPTY_ROOT_HEX, 'the derivation itself is not a no-op');
        // The gate is what keeps it out of balances_root while inert; prove it opens.
        await armed(500, async () => {
            assert.strictEqual(SUB.isEscrowLockedLeafActive(500, NETWORK, CHAIN), true);
            assert.strictEqual(SUB.isEscrowLockedLeafActive(499, NETWORK, CHAIN), false);
            // Arming the escrow leaf flips the derived version, exactly as a slot does.
            assert.strictEqual(SUB.stateRootVersion(500, NETWORK, CHAIN), 2);
            assert.strictEqual(SUB.stateRootVersion(499, NETWORK, CHAIN), 1);
        });
    });
});
