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
 * Integration test: bulk SEND canonical touched keys
 ********************************************************************/

'use strict';

const assert = require('assert');
const M = require('../../../../src/consensus/merkle.js');
const Send = require('../../../../src/actions/send/index.js');
const { leafOrNull } = require('../../../../src/state_commitment/leaf_values.js');
const { enforceTouchedSet } = require('../../../../src/state_commitment/touch_guards.js');
const { createMockIndexer, createBaseData, createTokenInfo } = require('../../../fixtures/mocks.js');

const SOURCE = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH';
const LOWER = 'bcrt1qe6l04hhwjg98fmggptdm0cemj6lm7hhwzahaul';
const UPPER = LOWER.toUpperCase();
const TICK = 'CASEKEY';
const TICK_ID = 7;

function installBalanceQueries(db, balances){
    db.doQuery.callsFake(async (sql, args = []) => {
        sql = String(sql);
        if(sql.startsWith('SELECT action_index FROM credits') ||
            sql.startsWith('SELECT action_index FROM debits')) return [];
        if(sql.startsWith('INSERT INTO credits') || sql.startsWith('INSERT INTO debits')) return [];
        if(sql.startsWith('SELECT address_id, tick_id, amount FROM balances')){
            let rows = [];
            for(let i = 0; i < args.length; i += 2){
                let key = args[i] + '\0' + args[i + 1];
                if(balances.has(key))
                    rows.push({ address_id: args[i], tick_id: args[i + 1], amount: balances.get(key) });
            }
            return rows;
        }
        if(sql.startsWith('INSERT INTO balances')){
            for(let i = 0; i < args.length; i += 3)
                balances.set(args[i + 1] + '\0' + args[i], String(args[i + 2]));
            return [];
        }
        if(sql.startsWith('DELETE FROM balances')){
            for(let i = 0; i < args.length; i += 2) balances.delete(args[i] + '\0' + args[i + 1]);
            return [];
        }
        if(sql.startsWith('SELECT id FROM mappings_actions')) return [];
        return [];
    });
}

function makeHarness(storedDestination){
    let indexer = createMockIndexer();
    let db = indexer.indexerDb;
    let balances = new Map([['1\0' + TICK_ID, '100']]);
    let names = new Map([[1, SOURCE], [2, storedDestination]]);
    indexer.util.resetLists();
    indexer.util.assertControllerCompleteness = async () => {};
    indexer.util.processDispenserSends = async () => {};
    db.config = indexer.config;
    db._smtTouched = new Set();
    db.smtAddressName = async (id) => names.get(Number(id));
    db.smtTickName = async (id) => Number(id) === TICK_ID ? TICK : null;
    db.smtTouchNames = async (addressIds, tickIds) => ({
        addresses: new Map(addressIds.map((id) => [id, names.get(Number(id))])),
        ticks: new Map(tickIds.map((id) => [id, Number(id) === TICK_ID ? TICK : null]))
    });
    installBalanceQueries(db, balances);
    let handler = new Send({
        config: indexer.config,
        util: indexer.util,
        mapper: indexer.mapper,
        decoderDb: indexer.decoderDb,
        indexerDb: db
    });
    return { db, balances, names, handler, bulkTree: new M.SparseMerkleTree(),
        legacyTree: new M.SparseMerkleTree() };
}

function addressId(harness, address){
    for(const [id, stored] of harness.names)
        if(String(stored).toLowerCase() === String(address).toLowerCase()) return id;
    return null;
}

function applyKeys(harness, tree, entries){
    for(const entry of entries){
        let [address, tick] = entry.split('\t');
        let amount = harness.balances.get(addressId(harness, address) + '\0' + TICK_ID) || '0';
        let leaf = leafOrNull(amount);
        tree.set(M.balanceKey('BTC', 'regtest', address, tick),
            leaf === null ? null : Buffer.from(leaf, 'hex'));
    }
    return tree.rootHex();
}

async function canonicalLedgerKeys(harness){
    let source = await harness.db.smtAddressName(1);
    let destination = await harness.db.smtAddressName(2);
    let tick = await harness.db.smtTickName(TICK_ID);
    return new Set([source + '\t' + tick, destination + '\t' + tick]);
}

async function commitBlock(harness, destination, blockIndex){
    let token = createTokenInfo({ TICK, TICK_ID, DECIMALS: 0 });
    harness.db.blockIndex = blockIndex;
    harness.db._smtTouched.clear();
    let ctx = {
        bulk: true,
        sendRows: [],
        credits: [[TICK, '10', destination]],
        debits: [[TICK, '10', SOURCE]],
        ticks: { [TICK]: token },
        addressIds: new Map([[SOURCE, 1], [destination, 2]]),
        indexTickIds: new Map([[TICK, TICK_ID]])
    };
    let data = createBaseData({ ACTION_INDEX: blockIndex, BLOCK_INDEX: blockIndex, SOURCE });
    await harness.handler.finishSend(data, ctx);
    let ledgerKeys = await canonicalLedgerKeys(harness);
    let bulkRoot = applyKeys(harness, harness.bulkTree, harness.db._smtTouched);
    await enforceTouchedSet(harness.db, blockIndex, harness.db._smtTouched, ledgerKeys);
    let legacyRoot = applyKeys(harness, harness.legacyTree, ledgerKeys);
    assert.strictEqual(bulkRoot, legacyRoot);
    return bulkRoot;
}

async function runOrder(order){
    let harness = makeHarness(order[0]);
    return [
        await commitBlock(harness, order[0], 102),
        await commitBlock(harness, order[1], 103)
    ];
}

describe('SEND case-variant touched keys @regression @tier1', function(){
    it('commits lowercase then uppercase with legacy balances-root parity', async function(){
        let roots = await runOrder([LOWER, UPPER]);
        assert.strictEqual(roots.length, 2);
    });

    it('commits uppercase then lowercase with legacy balances-root parity', async function(){
        let roots = await runOrder([UPPER, LOWER]);
        assert.strictEqual(roots.length, 2);
    });
});
