/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 *********************************************************************/

'use strict';

const assert = require('assert');
const eq = require('../../integration/setup/equivalence.js');

function fakeDb(markets, stats, counts = []){
    return async function(sql){
        if(sql === 'SHOW TABLES') return [
            { Tables_in_db: 'markets' },
            { Tables_in_db: 'stats_counts' },
            { Tables_in_db: 'stats_market' }
        ];
        if(sql === 'SELECT * FROM `markets`') return markets.map(row => ({ ...row }));
        if(sql === 'SELECT * FROM `stats_counts`') return counts.map(row => ({ ...row }));
        if(sql === 'SELECT * FROM `stats_market`') return stats.map(row => ({ ...row }));
        if(sql.includes('FROM `stats_market` t LEFT JOIN `markets` p')){
            return stats.map(row => {
                const market = markets.find(candidate => String(candidate.id) === String(row.market_id));
                return Object.assign({}, row, {
                    market_resolved_id: market ? market.id : null,
                    market_tick1_id: market ? market.tick1_id : null,
                    market_tick2_id: market ? market.tick2_id : null
                });
            });
        }
        throw new Error('unexpected statement: ' + sql);
    };
}

function market(id, tick1, tick2){
    return { id, tick1_id: tick1, tick2_id: tick2 };
}

function stats(marketId){
    return {
        market_id: marketId,
        priced: 1,
        active: 1,
        price_num: '2.000000000000000000',
        volume_num: '3.000000000000000000',
        change_num: '4.000000000000000000',
        abs_change_num: '4.000000000000000000',
        native_volume_num: null,
        updated_block: 104
    };
}

function count(scope, bucket, value){
    return { scope, bucket, value, last_index: 104, updated_block: 104 };
}

describe('equivalence oracle: stats_market @regression @tier1', function(){
    const content = { mode: 'content', labelA: 'survivor', labelB: 'fresh' };

    it('resolves node-local market ids through the tick pair in content mode', async function(){
        const survivor = fakeDb([market(2, 11, 12)], [stats(2)]);
        const fresh = fakeDb([market(1, 11, 12)], [stats(1)]);

        await eq.assertIndexerDbsEquivalent(survivor, fresh, content);
        await assert.rejects(eq.assertIndexerDbsEquivalent(survivor, fresh, { mode: 'strict' }),
            /NOT strict-equivalent in markets, stats_market/);
    });

    it('rejects a stats row attached to a different market pair', async function(){
        const survivor = fakeDb([
            market(2, 11, 12),
            market(3, 13, 14)
        ], [stats(2)]);
        const fresh = fakeDb([
            market(1, 11, 12),
            market(4, 13, 14)
        ], [stats(4)]);

        await assert.rejects(eq.assertIndexerDbsEquivalent(survivor, fresh, content),
            /NOT content-equivalent in stats_market/);
    });

    it('rejects dangling market pointers on both sides', async function(){
        const survivor = fakeDb([], [stats(91)]);
        const fresh = fakeDb([], [stats(92)]);

        await assert.rejects(eq.assertIndexerDbsEquivalent(survivor, fresh, content),
            /stats_market\.market_id 91 does not resolve in markets/);
    });

    it('ignores only cursor and ready meta rows in content mode', async function(){
        const survivorCounts = [
            count('meta', 'market.cursor', '100'),
            count('meta', 'market.ready', '0'),
            count('total', 'markets', '1')
        ];
        const freshCounts = [
            count('meta', 'market.cursor', '200'),
            count('meta', 'market.ready', '1'),
            count('total', 'markets', '1')
        ];
        const survivorStats = [stats(2)];
        const freshStats = [stats(1)];
        const survivor = fakeDb([market(2, 11, 12)], survivorStats, survivorCounts);
        const fresh = () => fakeDb([market(1, 11, 12)], freshStats, freshCounts);

        await eq.assertIndexerDbsEquivalent(survivor, fresh(), content);

        freshStats[0].price_num = '9.000000000000000000';
        await assert.rejects(eq.assertIndexerDbsEquivalent(survivor, fresh(), content),
            /NOT content-equivalent in stats_market/);

        freshStats[0].price_num = survivorStats[0].price_num;
        freshCounts[2] = count('total', 'markets', '2');
        await assert.rejects(eq.assertIndexerDbsEquivalent(survivor, fresh(), content),
            /NOT content-equivalent in stats_counts/);
    });
});
