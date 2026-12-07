/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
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
 * Bound the order, swap and dispenser expiry pass to a deterministic
 * prefix and carry the remaining due rows into later blocks.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');

const expiredItems = require('../../../../src/db/index_tables/expired_items.js');
const gateRegistry = require('../../../../src/consensus/gate_registry.js');
const passes = require('../../../../src/utility/block_passes.js');
const protocol = require('../../../../src/protocol/constants.js');

const CAP = protocol.ORDER_EXPIRY_MAX_PER_BLOCK;
const GATE = 'order_expiry_cap_activation.ORDER_EXPIRY_CAP_ACTIVATION';

function dueRows(count){
    return Array.from({ length: count }, (_, i) => ({
        type: i % 3 === 0 ? 'order' : (i % 3 === 1 ? 'swap' : 'dispenser'),
        action_index: i + 1,
        expiration: 10,
    }));
}

async function runNode(count, network = 'mainnet', blockIndexes = [100, 101]){
    let remaining = dueRows(count);
    const blocks = [];
    const limits = [];
    const db = {
        async getExpiredItems(_blockTime, limit){
            limits.push(limit);
            return remaining.slice(0, limit === undefined ? remaining.length : limit);
        },
        async getExpiredCoinpayObligations(){ return []; },
    };
    const actions = {
        async processAction(name, _payload, data){
            blocks[blocks.length - 1].push([name, data['ACTION_INDEX']]);
            remaining = remaining.filter(row => row.action_index !== data['ACTION_INDEX']);
        },
    };
    const context = { config: { NETWORK: network, COIN: 'BTC' } };

    for(const blockIndex of blockIndexes){
        blocks.push([]);
        await passes.processExpirations.call(context, actions, db, blockIndex, 1000 + blockIndex);
    }
    return { blocks, limits, remaining };
}

describe('order expiry per-block cap @regression @tier1', function(){
    it('publishes a positive protocol cap', function(){
        assert.strictEqual(CAP, 25);
    });

    it('limits the globally ordered database query', async function(){
        let query;
        let args;
        const db = {
            util: { isNull: value => value === null || value === undefined },
            async doQuery(sql, binds){ query = sql; args = binds; return []; },
        };

        await expiredItems.getExpiredItems.call(db, 1000, CAP);

        assert.match(query, /ORDER BY action_index ASC LIMIT \?/);
        assert.deepStrictEqual(args, [1000, 1000, 1000, CAP]);
    });

    it('processes one exact prefix and carries the remainder to the next block', async function(){
        const first = await runNode(CAP + 2);
        const second = await runNode(CAP + 2);

        assert.deepStrictEqual(first, second, 'two nodes must derive the same per-block actions');
        assert.deepStrictEqual(first.limits, [CAP, CAP]);
        assert.deepStrictEqual(first.blocks[0].map(([, index]) => index),
            Array.from({ length: CAP }, (_, i) => i + 1));
        assert.deepStrictEqual(first.blocks[1].map(([, index]) => index), [CAP + 1, CAP + 2]);
        assert.deepStrictEqual(first.remaining, []);
    });

    it('arms the cap at genesis on mainnet and regtest', function(){
        assert.strictEqual(gateRegistry.activeAt(GATE, 'mainnet', 'BTC', 0, null), true);
        assert.strictEqual(gateRegistry.activeAt(GATE, 'regtest', 'BTC', 0, null), true);
        assert.strictEqual(gateRegistry.activeAt(GATE, 'testnet', 'BTC', 165449, null), false);
        for(const coin of ['BTC', 'LTC', 'DOGE'])
            assert.strictEqual(gateRegistry.activeAt(GATE, 'testnet', coin, 999999999, null), false);
    });

    it('keeps the legacy full-drain behavior below activation', async function(){
        const result = await runNode(CAP + 2, 'testnet', [165449]);

        assert.deepStrictEqual(result.limits, [undefined]);
        assert.strictEqual(result.blocks[0].length, CAP + 2);
        assert.deepStrictEqual(result.remaining, []);
    });
});
