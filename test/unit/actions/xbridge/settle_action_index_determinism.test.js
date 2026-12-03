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
 ********************************************************************/

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const {
    BS,
    ESCROW_DOGE_ON_BTC,
    captureConsole,
    makeCtx,
    makeKey,
    makeTransfer,
    snapshotSet
} = require('../../bridge/bridge_settle.test/helpers/settle_fixtures.js');

function appliedState(state){
    return {
        actions: state.actions,
        credits: state.credits,
        debits: state.debits,
        mappings: state.mappings,
        settlements: state.settlements,
        settled: [...state.settled].sort(),
        settledLegs: [...state.settledLegs].sort()
    };
}

function stateHash(state){
    return crypto.createHash('sha256')
        .update(JSON.stringify(appliedState(state)), 'utf8')
        .digest('hex');
}

async function settle(rows, validators){
    const { ctx, state } = makeCtx({
        coin: 'BTC',
        validators,
        mirrorTransfers: rows,
        tokens: { XCHAIN: { TICK_ID: 7, DECIMALS: 8, SUPPLY: '100' } },
        balances: { 7: '100.00000000' }
    });
    let applied;
    await captureConsole(async () => { applied = await BS.processBridgeSettlePass(ctx); });
    return { applied, state: appliedState(state), stateHash: stateHash(state) };
}

describe('XBRIDGE settle action index determinism', function(){
    it('assigns identical indexes and state hash for different mirror arrival orders', async function(){
        const keys = [makeKey(), makeKey(), makeKey()];
        const validators = snapshotSet(keys);
        const rows = [
            makeTransfer(keys, {
                transfer_id: 'c'.repeat(64), snapshot_block: 1201,
                src_chain: 'DOGE', src_action_index: 4303, dest_chain: 'BTC', amount: '3.00000000'
            }),
            makeTransfer(keys, {
                transfer_id: 'b'.repeat(64), snapshot_block: 1200,
                src_chain: 'DOGE', src_action_index: 4302, dest_chain: 'BTC', amount: '2.00000000'
            }),
            makeTransfer(keys, {
                transfer_id: 'a'.repeat(64), snapshot_block: 1200,
                src_chain: 'DOGE', src_action_index: 4301, dest_chain: 'BTC', amount: '1.00000000'
            })
        ];

        const first = await settle(rows, validators);
        const second = await settle([rows[2], rows[0], rows[1]], validators);

        const indexes = run => Object.fromEntries(
            run.state.settlements.map(row => [row.transfer_id, row.action_index]));
        assert.deepStrictEqual(indexes(first), {
            ['a'.repeat(64)]: 5000,
            ['b'.repeat(64)]: 5001,
            ['c'.repeat(64)]: 5002
        });
        assert.deepStrictEqual(indexes(second), indexes(first));
        assert.deepStrictEqual(second.applied, first.applied);
        assert.deepStrictEqual(second.state, first.state);
        assert.strictEqual(second.stateHash, first.stateHash);
        assert.deepStrictEqual(first.state.debits, [
            ['XCHAIN', '1.00000000', ESCROW_DOGE_ON_BTC],
            ['XCHAIN', '2.00000000', ESCROW_DOGE_ON_BTC],
            ['XCHAIN', '3.00000000', ESCROW_DOGE_ON_BTC]
        ]);
    });
});
