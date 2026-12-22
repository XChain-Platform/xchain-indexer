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
 **********************************************************************/

'use strict';

const assert = require('assert');
const sinon = require('sinon');

const { getTestConfig } = require('../../../fixtures/config');
const Utility = require('../../../../src/utility.js');
const Database = require('../../../../src/db/index.js');

const TICK_ID = 7;

function makeDb(plan = {}){
    const util = new Utility();
    sinon.stub(util, 'logError');
    const db = new Database('127.0.0.1', 3306, 'xchain_btc_regtest', 'u', 'p',
        { config: getTestConfig(), util });
    const seen = [];
    sinon.stub(db, 'doQuery').callsFake(async (sql, args) => {
        const text = String(sql);
        seen.push({ sql: text, args });
        if(text.includes('WHERE t2.tick IN')) return plan.named || [];
        if(/FROM credits m/.test(text)) return plan.credits || [];
        if(/FROM debits m/.test(text)) return plan.debits || [];
        if(/FROM escrows m INNER JOIN actions/.test(text)) return plan.escrowsLedger || [];
        if(/FROM escrows m WHERE/.test(text)) return plan.escrowsTotal || [];
        if(/FROM balances m/.test(text)) return plan.balances || [];
        if(/SELECT tick_id, supply FROM tokens/.test(text)) return plan.tokens || [];
        return [];
    });
    return { db, seen };
}

function balancedPlan(over = {}){
    return Object.assign({
        named: [{ tick_id: TICK_ID, tick: 'TEST', decimals: 8 }],
        credits: [{ tick_id: TICK_ID, s: '100.00000000' }],
        balances: [{ tick_id: TICK_ID, s: '100.00000000' }],
        tokens: [{ tick_id: TICK_ID, supply: '100' }],
    }, over);
}

afterEach(function () {
    sinon.restore();
});

describe('Database.sanityCheckTicks rollback tick set @regression @tier1', function () {
    it('does no query for an empty, null-only or duplicate-free-empty list', async function () {
        const { db, seen } = makeDb();
        await db.sanityCheckTicks([]);
        await db.sanityCheckTicks([null, undefined, '']);
        assert.deepStrictEqual(seen, []);
    });

    it('deduplicates names and resolves them without creating ticker ids', async function () {
        const { db, seen } = makeDb();
        await db.sanityCheckTicks(['TEST', 'TEST', 'ROLLED_BACK']);
        assert.strictEqual(seen.length, 1, 'unresolved names stop after the read-only lookup');
        assert.deepStrictEqual(seen[0].args, ['TEST', 'ROLLED_BACK']);
        assert.match(seen[0].sql, /FROM tokens t1 INNER JOIN index_tickers t2/);
        assert.ok(!/INSERT|createTicker/i.test(seen[0].sql));
    });

    it('batches a large rollback tick set before building IN lists', async function () {
        const { db, seen } = makeDb();
        const names = Array.from({ length: 1001 }, (_, i) => 'T' + i);
        await db.sanityCheckTicks(names);
        assert.strictEqual(seen.length, 2);
        assert.strictEqual(seen[0].args.length, 1000);
        assert.deepStrictEqual(seen[1].args, ['T1000']);
    });

    it('passes a balanced surviving tick through every aggregate', async function () {
        const { db, seen } = makeDb(balancedPlan());
        await db.sanityCheckTicks(['TEST']);
        assert.strictEqual(seen.length, 7);
        assert.ok(seen.some(row => /FROM credits m/.test(row.sql)));
        assert.ok(seen.some(row => /FROM balances m/.test(row.sql)));
    });

    it('throws when the ledger disagrees with tokens.supply', async function () {
        const { db } = makeDb(balancedPlan({
            tokens: [{ tick_id: TICK_ID, supply: '99' }],
        }));
        await assert.rejects(() => db.sanityCheckTicks(['TEST']),
            /SanityError: ledger supply does not match token supply/);
    });

    it('throws when balances plus escrows disagree with tokens.supply', async function () {
        const { db } = makeDb(balancedPlan({
            balances: [{ tick_id: TICK_ID, s: '99.00000000' }],
        }));
        await assert.rejects(() => db.sanityCheckTicks(['TEST']),
            /SanityError: total supply does not match token supply/);
    });
});
