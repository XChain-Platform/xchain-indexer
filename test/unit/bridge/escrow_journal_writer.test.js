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
 * escrow_leaf_journal writer conformance (SPV sub-tree Stage B,
 * attributing ledger rows to their locker).
 *
 * THE ATTRIBUTION VECTORS ARE THE IMPORTANT TESTS HERE. The writer's totals are
 * the ledger's own rows re-keyed to their locker, so per-tick sums are conserved
 * BY CONSTRUCTION and no runtime check can see a row attributed to the wrong
 * locker within a tick. These vectors are the only guard on that: one per
 * recipient-keyed site family, asserting the exact locker each row resolves to,
 * with the ORDER_MATCH/SWAP_MATCH give/get orientation pinned in BOTH directions
 * (the two tables store opposite perspectives, which is precisely the mistake a
 * future edit would make).
 *
 * STUB HONESTY, as in the Stage A suites: the db stub honours the shape of each
 * query the writer issues; it cannot prove the SQL runs on MariaDB, only that
 * the attribution rules, accumulation, change-log semantics and fail-closed
 * throws behave as frozen.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');
const { siblingCheckout, skipOrFail } = require('../../helpers/sibling_checkout.js');

const W = require('../../../src/consensus/escrow_journal_writer.js');
const { SO, RC, T1, makeDb, esc } = require('./escrow_journal_writer.test/helpers/journal_db.js');
const { sourceWritesEscrow, escrowWriters, recordedTypes } = require('./escrow_journal_writer.test/helpers/escrow_writers.js');

// Types the scan ties to an escrow writer that never put a row on it. Each reason is a
// fact about the handler; a type leaves this list the day its reason stops being true.
const NO_ROW_WRITTEN = {
    BET_EDIT: 'BET format 4 edits a feed list and moves no stake (bet/settle.js writes rows for formats 1 to 3)',
    DEPLOY:   'the shared slash writer releases a stake on the contract, and one being created has none'
};

// Every other recorded action type that moves no escrow. A NEW action type belongs
// either here or in the owner rules, so adding one without deciding fails below.
const WRITES_NO_ESCROW = [
    'ADDRESS', 'AIRDROP', 'ANCHOR', 'BATCH', 'BROADCAST', 'CALLBACK', 'COLLECT', 'DELEGATE',
    'DEPOSIT', 'DESTROY', 'DIVIDEND', 'FILE', 'ISSUE', 'LINK', 'LIST', 'LIST_SHARE', 'MESSAGE',
    'MINT', 'NODEPROOF', 'PRICE', 'ROLLCALL', 'SEND', 'SLEEP', 'UNKNOWN', 'WITHDRAW', 'XBRIDGE',
    'XCALL', 'XEXEC', 'XPOLICY'
];

const hasRule = (type) => W.SELF_ATTRIBUTING.has(type) || !!W.RESOLVERS[type];

describe('escrow journal writer: attribution exhaustiveness @regression', function(){

    it('every action an escrow-pushing handler can mint has a frozen attribution rule', function(){
        const { owners, unowned } = escrowWriters();
        assert.deepStrictEqual(unowned, [],
            'these files write escrow rows under no known action type; name it in helpers/escrow_writers.js');
        const missing = [...owners].filter(([type]) => !hasRule(type) && !NO_ROW_WRITTEN[type])
            .map(([type, files]) => type + ' (' + [...files].join(', ') + ')');
        assert.deepStrictEqual(missing, [],
            'these action types write escrow rows with no attribution rule, so a block holding one can never commit; ' +
            'classify them in escrow_journal_writer/attribution.js');
        // Sanity that the derivation itself still sees the family it must: if a
        // refactor breaks the scan, every assertion above passes vacuously.
        for(const expected of ['ORDER', 'ORDER_CANCEL', 'SWAP_CANCEL', 'DISPENSER_EDIT', 'BET', 'SWEEP',
                               'STAKE', 'UNSTAKE', 'SLASH', 'EXECUTE', 'VOTE', 'ATTEST'])
            assert.ok(owners.has(expected), 'the action-name derivation no longer finds ' + expected +
                '; the guard would pass vacuously');
        for(const type of Object.keys(NO_ROW_WRITTEN))
            assert.ok(owners.has(type) && !hasRule(type), type + ' no longer needs its NO_ROW_WRITTEN entry');
        // The two sets must not overlap: a type resolving two ways is a fork.
        for(const a of Object.keys(W.RESOLVERS))
            assert.ok(!W.SELF_ATTRIBUTING.has(a), a + ' is classified both self-attributing and resolved');
    });

    it('every recorded action type has an owner rule or is declared to write no escrow row', function(){
        const types = recordedTypes();
        const { owners } = escrowWriters();
        const declared = new Set(WRITES_NO_ESCROW.concat(Object.keys(NO_ROW_WRITTEN)));
        assert.deepStrictEqual([...types].filter(t => !hasRule(t) && !declared.has(t)), [],
            'new action types: give each an owner rule, or declare here that it writes no escrow row');
        assert.deepStrictEqual([...declared].filter(t => hasRule(t) || !types.has(t)), [],
            'declared to write no escrow row, but the type has a rule or is no longer recorded');
        assert.deepStrictEqual(WRITES_NO_ESCROW.filter(t => owners.has(t)), [],
            'declared to write no escrow row, but its handler writes one');
        assert.deepStrictEqual([...owners.keys()].filter(t => !types.has(t)), [],
            'the scan derived a name no action row is recorded under');
    });

    it('the writer scan sees an escrow row however the handler builds it', function(){
        const call = (rows) => 'async function f(){ ' + rows + ' }';
        for(const src of ['escrows.push([t, a, s]); await u.processTransactionLedgerChanges(db, d, c, b, escrows);',
                          'let escrows = [[t, a, s]]; await u.processTransactionLedgerChanges(db, d, [], b, escrows);',
                          'await u.processTransactionLedgerChanges(db, d, [], b, [[t, a, s]]);',
                          'let locks = [[t, a, s]]; await u.processTransactionLedgerChanges(db, d, [], b, locks);',
                          'await u.processTransactionLedgerChanges(...args);',
                          'await db.createEscrow(i, t, a, s);',
                          "await db.createLedgerChangeRecord('escrows', i, t, a, s);",
                          "await db.doQuery('INSERT INTO escrows (action_index) VALUES (?)', [i]);"])
            assert.strictEqual(sourceWritesEscrow(call(src)), true, src);
        for(const src of ['await u.processTransactionLedgerChanges(db, d, c, b);',
                          'await u.processTransactionLedgerChanges(db, d, c, b, []);',
                          "await db.createLedgerChangeRecord('credits', i, t, a, s);",
                          'let escrows = [];'])
            assert.strictEqual(sourceWritesEscrow(call(src)), false, src);
    });
});

describe('escrow journal writer: attribution exhaustiveness @regression', function(){

    it('the whole DISPENSER family resolves through the dispenser row, never the row address', function(){
        // checkDispenserAuthority (actions/dispenser/index.js) admits a format-2 refill from the owner OR the
        // dispenser's GET_ADDRESS, so a DISPENSER_EDIT escrow row can carry an
        // address that is not the lock's owner, while every release pays out
        // against the dispenser's own SOURCE. Self-attributing any of them would
        // strand a positive on the refiller and drive the owner negative at
        // expiry: a fail-loud halt at the arming block.
        for(const a of Object.keys(W.DISPENSER_FAMILY)){
            assert.ok(W.RESOLVERS[a], a + ' must be resolved, not self-attributed');
            assert.ok(!W.SELF_ATTRIBUTING.has(a), a + ' must not be self-attributing');
        }
        // And the authority gate that forces this is still what it was.
        const disp = fs.readFileSync(path.resolve(__dirname, '../../../src/actions/dispenser/index.js'), 'utf8');
        assert.ok(/data\['SOURCE'\]!=dispenserInfo\['SOURCE'\] && data\['SOURCE'\]!=dispenserInfo\['GET_ADDRESS'\]/.test(disp),
            'dispenser edit authority changed; re-derive whether the family still needs row-resolution');
    });

    it('an UNKNOWN action type with an escrow row throws instead of guessing', async function(){
        const db = makeDb({ escrows: [esc(9, 'XFUTURE', RC, T1, 1, '5', 100)] });
        await assert.rejects(() => W.writeEscrowJournal(db, 100), /no attribution rule/);
    });

    it('a row whose refs do not survive the joins throws instead of vanishing', async function(){
        // The INNER JOINs drop rows with NULL/dangling address or tick refs; the
        // count cross-check turns that silent drop into a halt.
        const db = makeDb({ escrows: [esc(9, 'ORDER', SO, T1, 1, '5', 100)], phantomRows: 1 });
        await assert.rejects(() => W.writeEscrowJournal(db, 100), /unresolvable address\/tick\/action refs/);
    });
});

describe('escrow journal writer: block-path wiring @regression', function(){

    it('the SOURCE calls the writer, full:true exactly at the arming block and the shadow window start', function(){
        // Pinned at source level because both full-pass sites are one-shots: if
        // the flag is wrong at the arming block, nothing later notices and the
        // chain has already committed the wrong balances_root; if it is wrong at
        // the window start, the whole dry run shadows a journal missing every
        // position opened before the window.
        const sc = fs.readFileSync(path.resolve(__dirname, '../../../src/state_commitment/index.js'), 'utf8');
        assert.ok(/EJW\.writeEscrowJournal\(db, blockIndex, \{ full: armingBlock \|\| windowStart \}\)/.test(sc),
            'computeAndStoreRoots must call the writer with the arming-or-window-start flag');
        // The TRUE arming block must full-replay even when a shadow ran right up
        // to it (armed-wins correction of a drifted shadow journal), so its
        // trigger is the ARMED map alone, never the shadow one.
        assert.ok(/armingBlock = escArmed && !SUB\.isEscrowLockedLeafActive\(blockIndex - 1/.test(sc),
            'the arming block is the first ARMED height, regardless of any preceding shadow window');
        assert.ok(/windowStart = escShadow && !SUB\.isEscrowLockedLeafShadowActive\(blockIndex - 1/.test(sc),
            'the window start is the first SHADOW height');
        const idx = sc.indexOf('EJW.writeEscrowJournal');
        const gate = sc.lastIndexOf('if(escArmed || escShadow)', idx);
        assert.ok(gate !== -1 && idx - gate < 800, 'the writer call must be gated on the escrow leaf being armed or shadowing');
    });

    it('the FOLLOWER never writes the journal (it replicates)', function(){
        // An absent follower still fails on the read below, as it always has. A present one
        // reached through a lane symlink into a live main checkout is refused instead of read.
        // The follower module sits at src/state_commitment/index.js, or at the flat
        // src/stateCommitment.js in a sibling from before that move; read whichever it has.
        const followerRoot = process.env.XCHAIN_SYNC_DIR
            ? path.resolve(process.env.XCHAIN_SYNC_DIR)
            : path.resolve(__dirname, '../../../../xchain-sync');
        const followerPaths = [path.join(followerRoot, 'src/state_commitment/index.js'),
            path.join(followerRoot, 'src/stateCommitment.js')];
        const followerPath = followerPaths.find((candidate) => fs.existsSync(candidate)) || followerPaths[0];
        const followerVerdict = siblingCheckout(__dirname, followerPath);
        if (!followerVerdict.usable && fs.existsSync(followerVerdict.path))
            return skipOrFail(this, followerVerdict, 'the follower never-writes-the-journal pin');
        const follower = fs.readFileSync(
            followerPath, 'utf8');
        assert.ok(!/writeEscrowJournal/.test(follower),
            'xchain-sync must not write escrow_leaf_journal; it replicates the source\'s rows');
    });

    it('the writer never consults family aggregates, status predicates, or a clock', function(){
        // The failure mode this design retired: recomputing what "locked" means.
        // Comments are stripped so prose about the old design cannot trip it.
        // Entry plus every part, read as one text. Scanning the entry alone would pass
        // vacuously the moment a banned read moved into escrow_journal_writer/: this
        // guard grades ABSENCE, so a narrower read is a weaker guard that still looks green.
        const WRITER = path.resolve(__dirname, '../../../src/consensus/escrow_journal_writer.js');
        const PARTS  = path.resolve(__dirname, '../../../src/consensus/escrow_journal_writer');
        const src  = [WRITER]
            .concat(fs.readdirSync(PARTS).filter(f => f.endsWith('.js')).sort()
                .map(f => path.join(PARTS, f)))
            .map(f => fs.readFileSync(f, 'utf8')).join('\n');
        const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        for(const banned of ['getOrderAmountsRemaining', 'getDispenserAmountRemaining', 'getDispenserInfo',
                             'getAddressEscrows', "status = 'open'", 'bet_status'])
            assert.ok(code.indexOf(banned) === -1, 'writer must not use ' + banned + '; totals derive from the ledger rows');
    });
});
