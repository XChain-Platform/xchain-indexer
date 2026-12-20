/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 *
 * The many-height capability-stake proof RPC: one answer per height that equals
 * the single-height RPC's, with reads that do not grow with the height count.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const { getTestConfig } = require('../../../../fixtures/config.js');
const Utility = require('../../../../../src/utility.js');
const Database = require('../../../../../src/db/index.js');
const SC = require('../../../../../src/state_commitment/index.js');
const M = require('../../../../../src/consensus/merkle.js');
const { buildCapabilitiesRpc } = require('../../../../../src/api/rpc/capabilities.js');
const { readApiSource } = require('../../../../helpers/api_source.js');

const CAPABILITY = 'price';
const BASE = 90210;
const PK_ONE = '11'.repeat(32);
const PK_TWO = '22'.repeat(32);
const PK_ABSENT = '33'.repeat(32);
const ROWS = [
    { pubkey: PK_ONE, source: 'source-alpha', weight: '4' },
    { pubkey: PK_ONE, source: 'source-beta', weight: '7' },
    { pubkey: PK_TWO, source: 'source-beta', weight: '7' }
];

afterEach(function(){ sinon.restore(); });

function newDb(config){
    const util = new Utility();
    sinon.stub(util, 'logError');
    return new Database('127.0.0.1', 3306, 'xchain_btc_regtest', 'u', 'p',
        { config: config || getTestConfig(), util });
}

async function stakesTree(store, rows){
    const smt = new SC.PersistentSMT(store);
    const total = M.sumCanonicalAmounts(Array.from(new Map(rows.map(r => [r.source, r.weight])).values()));
    const entries = rows.map(row => [
        M.toHex(M.stakeKey(row.pubkey, CAPABILITY)),
        M.toHex(M.stakeMemberLeaf(row.source, row.weight))
    ]);
    entries.push([M.toHex(M.stakeKey(M.STAKE_TOTAL_PUBKEY, CAPABILITY)), M.toHex(M.stakeTotalLeaf(total))]);
    return smt.buildFull(entries);
}

// A distinct balances root per height, so heights differ the way real blocks do.
function balancesRoot(height){
    return M.toHex(M.nodeHash(M.toHex(M.EMPTY_SMT_ROOT), String(height).padStart(64, '0')));
}

function rootRows(query, args, rootFor){
    const heights = /block_index\s+IN/i.test(query) ? args.slice(2) : [args[2]];
    return heights.filter(h => rootFor(h) !== null).map(height => ({
        block_index: height,
        balances_root: balancesRoot(height),
        stakes_root: rootFor(height),
        contract_state_root: null
    }));
}

async function nodeRows(store, args){
    const rows = [];
    for(const hash of args){
        const row = await store.get(hash);
        if(row) rows.push({ node_hash: hash, left_hash: row.left_hash, right_hash: row.right_hash });
    }
    return rows;
}

// A BTC db whose heights map to stakes roots through `rootFor`; every read is counted.
function fixtureDb(store, rootFor, weightsFor){
    const db = newDb();
    const reads = { roots: 0, nodes: 0, weights: 0 };
    sinon.stub(db, 'getStakeWeightsByCapability').callsFake(async (capability, height) => {
        reads.weights++;
        return weightsFor(height);
    });
    sinon.stub(db, 'doQueryStrict').callsFake(async (query, args) => {
        if(/FROM\s+state_tree_roots/i.test(query)){ reads.roots++; return rootRows(query, args, rootFor); }
        if(/FROM\s+state_tree_nodes/i.test(query)){ reads.nodes++; return nodeRows(store, args); }
        throw new Error('unexpected query: ' + query);
    });
    return { db, reads };
}

function heights(count){
    return Array.from({ length: count }, (_, i) => BASE + i);
}

// The single-height answer rebuilt from a many-height answer, as the mirror client does.
function joined(answer, height){
    const block = answer.blocks.find(entry => entry.block_index === height);
    const group = answer.groups[block.group];
    return {
        chain: answer.chain, network: answer.network, block_index: height,
        sub_roots: block.sub_roots,
        members: group.members, total: group.total, total_proof: group.total_proof
    };
}

async function answersLikeSingleHeight(){
    const store = new SC.MemoryNodeStore();
    const root = await stakesTree(store, ROWS);
    const { db } = fixtureDb(store, () => root, () => ROWS);
    const rpc = buildCapabilitiesRpc({ indexer: { indexerDb: { apiView: () => db } } });
    const pubkeys = [PK_ONE.toUpperCase(), PK_TWO, PK_ABSENT];
    const answer = await rpc.getcapabilitystakeproofs({
        capability: CAPABILITY, block_indexes: heights(3), pubkeys
    });
    assert.strictEqual(answer.groups.length, 1);
    for(const height of heights(3)){
        const single = await db.getCapabilityStakeProof(CAPABILITY, height, pubkeys);
        assert.deepStrictEqual(joined(answer, height), single);
    }
}

async function readsFlatInHeightCount(){
    const store = new SC.MemoryNodeStore();
    const root = await stakesTree(store, ROWS);
    const counts = [];
    for(const count of [2, 16]){
        const { db, reads } = fixtureDb(store, () => root, () => ROWS);
        const answer = await db.getCapabilityStakeProofs(CAPABILITY, heights(count), [PK_ONE, PK_TWO]);
        assert.strictEqual(answer.blocks.length, count);
        counts.push(reads);
    }
    assert.deepStrictEqual(counts[1], counts[0]);
    assert.strictEqual(counts[0].roots, 1);
    assert.strictEqual(counts[0].weights, 1);
}

async function groupsByRootAndDefersPastCap(){
    const store = new SC.MemoryNodeStore();
    const roots = [];
    for(let i = 0; i < 5; i++){
        const rows = ROWS.map(row => Object.assign({}, row, { weight: String(Number(row.weight) + i) }));
        roots.push({ root: await stakesTree(store, rows), rows });
    }
    const slot = height => Math.floor((height - BASE) / 2);
    const { db } = fixtureDb(store, h => roots[slot(h)].root, h => roots[slot(h)].rows);
    const answer = await db.getCapabilityStakeProofs(CAPABILITY, heights(10), [PK_ONE]);
    assert.strictEqual(answer.groups.length, 4);
    assert.deepStrictEqual(answer.blocks.map(b => b.error || b.group),
        [0, 0, 1, 1, 2, 2, 3, 3, 'DEFERRED', 'DEFERRED']);
    for(const height of heights(8))
        assert.deepStrictEqual(joined(answer, height),
            await db.getCapabilityStakeProof(CAPABILITY, height, [PK_ONE]));
}

async function marksMissingTreeAndNullGroup(){
    const store = new SC.MemoryNodeStore();
    const root = await stakesTree(store, ROWS);
    const { db } = fixtureDb(store, h => (h === BASE + 1 ? null : root), () => ROWS.slice(0, 1));
    const answer = await db.getCapabilityStakeProofs(CAPABILITY, heights(3), [PK_ONE]);
    assert.deepStrictEqual(answer.groups, [null]);
    assert.deepStrictEqual(answer.blocks.map(b => b.error || b.group), [null, 'NO_STATE_TREE', null]);
}

async function refusesShapesTheHubNeverSends(){
    const offBtc = newDb(Object.assign({}, getTestConfig(), { COIN: 'LTC' }));
    assert.deepStrictEqual(await offBtc.getCapabilityStakeProofs(CAPABILITY, [BASE], []),
        { error: 'STAKES_BTC_ONLY' });
    const db = newDb();
    sinon.stub(db, 'doQueryStrict').rejects(new Error('must not read'));
    const bad = [
        [CAPABILITY, [], []],
        [CAPABILITY, heights(33), []],
        [CAPABILITY, [BASE, BASE], []],
        [CAPABILITY, [String(BASE)], []],
        [CAPABILITY, [-1], []],
        [CAPABILITY, BASE, []],
        ['unknown', [BASE], []],
        [CAPABILITY, [BASE], ['not-a-pubkey']],
        [CAPABILITY, [BASE], new Array(257).fill(PK_ONE)]
    ];
    for(const args of bad)
        assert.deepStrictEqual(await db.getCapabilityStakeProofs(...args), { error: 'BAD_PARAMS' },
            JSON.stringify(args).slice(0, 80));
    const rpc = buildCapabilitiesRpc({ indexer: { indexerDb: { apiView: () => db } } });
    assert.deepStrictEqual(await rpc.getcapabilitystakeproofs(), { error: 'BAD_PARAMS' });
}

function isFederationRead(){
    const source = readApiSource();
    const match = source.match(/const\s+FEDERATION_READ_METHODS\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
    assert.ok(match);
    assert.ok(/['"]getcapabilitystakeproofs['"]/.test(match[1]));
}

describe('getcapabilitystakeproofs @regression @tier1', function(){
    it('answers every height exactly as the single-height proof does', answersLikeSingleHeight);
    it('reads the same at 2 and 16 heights over one stakes root', readsFlatInHeightCount);
    it('proves one group per distinct root and defers heights past the root cap', groupsByRootAndDefersPastCap);
    it('marks a missing tree per height and a root with no matching row as a null group', marksMissingTreeAndNullGroup);
    it('refuses every request shape the hub never sends', refusesShapesTheHubNeverSends);
    it('is a federation read like the single-height proof', isFederationRead);
});
