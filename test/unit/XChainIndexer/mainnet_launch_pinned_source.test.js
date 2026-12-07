// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const Actions = require('../../../src/actions/index.js');
const Utility = require('../../../src/utility.js');
const gateRegistry = require('../../../src/consensus/gate_registry.js');
const { openingPassesContext } = require('./opening_passes.test/helpers/opening_passes_context.js');

const BLOCK = 9;
const PRELAUNCH = 1700000000;
const LAUNCH = 1798761600;
const PINNED = '1FeesxM9LTEjBYVTkynK6jfDBgvksuh2WL';
const UNLISTED_SEND = '1UnlistedSend';
const UNLISTED_PRICE = '1UnlistedPrice';

const txs = (blockTime) => [
    { tx_hash: 'pinned-send', source: PINNED, data: 'SEND|0|x', block_index: BLOCK, block_time: blockTime },
    { tx_hash: 'pinned-issue', source: PINNED, data: 'ISSUE|0|XCHAIN', block_index: BLOCK, block_time: blockTime },
    { tx_hash: 'unlisted-send', source: UNLISTED_SEND, data: 'SEND|0|y', block_index: BLOCK, block_time: blockTime },
    { tx_hash: 'validator-price', source: UNLISTED_PRICE, data: 'PRICE|0|1|1|100|1', block_index: BLOCK, block_time: blockTime }
];

function recordingActions(network, rows){
    const actions = Object.create(Actions.prototype);
    actions.config = { COIN: 'BTC', NETWORK: network };
    actions.util = new Utility(actions.config);
    actions.actionAliases = {};
    actions.protocolChanges = {
        isDefined: () => true,
        isEnabled: async () => true
    };
    actions.indexerDb = {
        createAddress: async (address) => {
            if(!actions.util.isNull(address)) rows.addresses.add(address);
            return rows.addresses.size;
        },
        createTransaction: async (hash) => {
            rows.transactionHashes.push(hash);
            return rows.transactionHashes.length;
        },
        createTxIndex: async (data) => {
            rows.transactions.push(data.TX_HASH);
            return rows.transactions.length;
        },
        createActionIndex: async (data) => {
            rows.actions.push({ tx_hash: data.TX_HASH, action: data.ACTION });
            return rows.actions.length;
        }
    };
    actions.processAction = async () => {};
    return actions;
}

async function processed(network, blockTime){
    const { ctx } = openingPassesContext({ network });
    const rows = { addresses: new Set(), transactionHashes: [], transactions: [], actions: [] };
    ctx.actions = recordingActions(network, rows);
    assert.strictEqual(ctx.actions.processTransaction, Actions.prototype.processTransaction);
    await ctx.runOpeningPasses({ blockToParse: BLOCK, blockTime, blockTransactions: txs(blockTime) });
    return rows;
}

function assertTransactionRows(rows, expected){
    assert.deepStrictEqual(rows.transactionHashes, expected);
    assert.deepStrictEqual(rows.transactions, expected);
    assert.deepStrictEqual(rows.actions.map((row) => row.tx_hash), expected);
}

describe('mainnet launch pinned source through the opening passes', function () {
    it('admits pinned SEND and ISSUE plus validator PRICE v0 while leaving no rows for an unlisted SEND', async function () {
        const seeds = gateRegistry.get('prelaunch_seed_sources.PRELAUNCH_SEED_SOURCES');
        const mainnetSeeds = seeds['BTC:mainnet'];
        const mainnetUtil = new Utility({ COIN: 'BTC', NETWORK: 'mainnet' });
        assert.strictEqual(Array.isArray(mainnetSeeds), true);
        assert.strictEqual(mainnetSeeds.length > 0, true);
        assert.strictEqual(mainnetSeeds.includes(PINNED), true);
        assert.strictEqual(mainnetSeeds.every((source) => mainnetUtil.isCryptoAddress(source, 'BTC', 'mainnet')), true);
        assert.strictEqual(mainnetSeeds.includes(UNLISTED_SEND), false);

        const rows = await processed('mainnet', PRELAUNCH);
        assertTransactionRows(rows, ['pinned-send', 'pinned-issue', 'validator-price']);
        assert.deepStrictEqual(rows.actions, [
            { tx_hash: 'pinned-send', action: 'SEND' },
            { tx_hash: 'pinned-issue', action: 'ISSUE' },
            { tx_hash: 'validator-price', action: 'PRICE' }
        ]);
        assert.deepStrictEqual([...rows.addresses], [PINNED, UNLISTED_PRICE]);
        assert.strictEqual(rows.addresses.has(UNLISTED_SEND), false);
        assert.strictEqual(rows.transactionHashes.includes('unlisted-send'), false);
        assert.strictEqual(rows.transactions.includes('unlisted-send'), false);
        assert.strictEqual(rows.actions.some((row) => row.tx_hash === 'unlisted-send'), false);
    });

    it('admits every transaction on mainnet at the launch instant', async function () {
        const rows = await processed('mainnet', LAUNCH);
        assert.deepStrictEqual([...rows.addresses], [PINNED, UNLISTED_SEND, UNLISTED_PRICE]);
        assertTransactionRows(rows, txs(LAUNCH).map((tx) => tx.tx_hash));
    });

    it('admits every transaction on testnet before launch', async function () {
        const rows = await processed('testnet', PRELAUNCH);
        assert.deepStrictEqual([...rows.addresses], [PINNED, UNLISTED_SEND, UNLISTED_PRICE]);
        assertTransactionRows(rows, txs(PRELAUNCH).map((tx) => tx.tx_hash));
    });
});
