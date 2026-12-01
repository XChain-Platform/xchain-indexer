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
const gateRegistry = require('../../../src/consensus/gate_registry.js');
const { openingPassesContext } = require('./opening_passes.test/helpers/opening_passes_context.js');

const BLOCK = 9;
const PRELAUNCH = 1700000000;
const LAUNCH = 1798761600;
const PINNED = '1XChain3M4uRwcHqt4XuhVBUQ8cL4qQsA';
const UNLISTED_SEND = '1UnlistedSend';
const UNLISTED_PRICE = '1UnlistedPrice';

const txs = () => [
    { tx_hash: 'pinned-send', source: PINNED, data: 'SEND|0|x' },
    { tx_hash: 'pinned-issue', source: PINNED, data: 'ISSUE|0|XCHAIN' },
    { tx_hash: 'unlisted-send', source: UNLISTED_SEND, data: 'SEND|0|y' },
    { tx_hash: 'validator-price', source: UNLISTED_PRICE, data: 'PRICE|0|1|1|100|1' }
];

async function processed(network, blockTime){
    const { ctx } = openingPassesContext({ network });
    const rows = { addresses: [], transactions: [], actions: [] };
    ctx.actions.processTransaction = async (tx) => {
        rows.addresses.push(tx.source);
        rows.transactions.push(tx.tx_hash);
        rows.actions.push({ tx_hash: tx.tx_hash, action: tx.data.split('|')[0] });
    };
    await ctx.runOpeningPasses({ blockToParse: BLOCK, blockTime, blockTransactions: txs() });
    return rows;
}

describe('mainnet launch pinned source through the opening passes', function () {
    it('admits pinned SEND and ISSUE plus validator PRICE v0 while leaving no rows for an unlisted SEND', async function () {
        const seeds = gateRegistry.get('prelaunch_seed_sources.PRELAUNCH_SEED_SOURCES');
        assert.deepStrictEqual(seeds['BTC:mainnet'], [PINNED]);

        const rows = await processed('mainnet', PRELAUNCH);
        assert.deepStrictEqual(rows.transactions, ['pinned-send', 'pinned-issue', 'validator-price']);
        assert.deepStrictEqual(rows.actions, [
            { tx_hash: 'pinned-send', action: 'SEND' },
            { tx_hash: 'pinned-issue', action: 'ISSUE' },
            { tx_hash: 'validator-price', action: 'PRICE' }
        ]);
        assert.deepStrictEqual(rows.addresses, [PINNED, PINNED, UNLISTED_PRICE]);
        assert.strictEqual(rows.addresses.includes(UNLISTED_SEND), false);
        assert.strictEqual(rows.transactions.includes('unlisted-send'), false);
        assert.strictEqual(rows.actions.some((row) => row.tx_hash === 'unlisted-send'), false);
    });

    it('admits every transaction on mainnet at the launch instant', async function () {
        const rows = await processed('mainnet', LAUNCH);
        assert.deepStrictEqual(rows.transactions, txs().map((tx) => tx.tx_hash));
    });

    it('admits every transaction on testnet before launch', async function () {
        const rows = await processed('testnet', PRELAUNCH);
        assert.deepStrictEqual(rows.transactions, txs().map((tx) => tx.tx_hash));
    });
});
