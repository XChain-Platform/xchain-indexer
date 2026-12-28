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
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const { getTestConfig } = require('../../../fixtures/config');
const Utility = require('../../../../src/utility');
const Database = require('../../../../src/db');
const { getOpenOrdersByList, getOpenSwapsByList,
        getOpenMarketsByTokenList } = require('../../../../src/db/lists/rematch');

const LIST_ROOT = 500;
const LIST_EDIT = 501;
const LIST_EDIT_OF_EDIT = 502;

function marketRows(){
    return [
        { action_index: 80, allow_list: null, block_list: 600 },
        { action_index: 20, allow_list: null, block_list: LIST_ROOT },
        { action_index: 70, allow_list: LIST_EDIT, block_list: null },
        { action_index: 90, allow_list: LIST_EDIT_OF_EDIT, block_list: null },
        { action_index: 10, allow_list: LIST_ROOT, block_list: null },
        { action_index: 60, allow_list: LIST_ROOT, block_list: null },
        { action_index: 50, allow_list: 600, block_list: null },
        { action_index: 40, allow_list: LIST_ROOT, block_list: null },
        { action_index: 30, allow_list: null, block_list: null }
    ];
}

function statusRows(){
    let rows = [10, 20, 30, 40, 50, 70, 80, 90].map(action_index => ({
        action_index: action_index * 10,
        market_action_index: action_index,
        status: 'open'
    }));
    rows.push(
        { action_index: 600, market_action_index: 60, status: 'open' },
        { action_index: 601, market_action_index: 60, status: 'complete' }
    );
    return rows;
}

function editRows(){
    return [
        { action_index: 300, market_action_index: 30, allow_list: 600, block_list: null, status: 'valid' },
        { action_index: 301, market_action_index: 30, allow_list: LIST_ROOT, block_list: null, status: 'valid' },
        { action_index: 400, market_action_index: 40, allow_list: LIST_ROOT, block_list: null, status: 'valid' },
        { action_index: 401, market_action_index: 40, allow_list: 0, block_list: null, status: 'valid' },
        { action_index: 500, market_action_index: 50, allow_list: LIST_ROOT, block_list: null, status: 'invalid' },
        { action_index: 800, market_action_index: 80, allow_list: null, block_list: LIST_EDIT, status: 'valid' }
    ];
}

function latestStatus(statuses, action_index){
    return statuses
        .filter(row => row.market_action_index === action_index)
        .sort((a, b) => b.action_index - a.action_index)[0];
}

function referencesAny(row, targets){
    return targets.has(String(row.allow_list)) || targets.has(String(row.block_list));
}

function matchingMarketRows(sql, args, fixtures){
    assert.match(sql, /SELECT MAX\(latest\.action_index\)/i);
    assert.match(sql, /st\.status='open'/i);
    assert.deepStrictEqual(args, [
        LIST_ROOT, LIST_EDIT, LIST_EDIT_OF_EDIT,
        LIST_ROOT, LIST_EDIT, LIST_EDIT_OF_EDIT,
        LIST_ROOT, LIST_EDIT, LIST_EDIT_OF_EDIT,
        LIST_ROOT, LIST_EDIT, LIST_EDIT_OF_EDIT
    ]);
    const targets = new Set([String(LIST_ROOT), String(LIST_EDIT), String(LIST_EDIT_OF_EDIT)]);
    const rows = fixtures.markets.filter(market => {
        const latest = latestStatus(fixtures.statuses, market.action_index);
        const namedByEdit = fixtures.edits.some(edit =>
            edit.market_action_index === market.action_index && referencesAny(edit, targets));
        return latest && latest.status === 'open' &&
            (referencesAny(market, targets) || namedByEdit);
    }).sort((a, b) => a.action_index - b.action_index);
    fixtures.candidateIndexes.push(...rows.map(row => row.action_index));
    return rows;
}

function childListRows(args, listParentsRead){
    listParentsRead.push(args[0]);
    const children = {
        [LIST_ROOT]: [{ action_index: LIST_EDIT }],
        [LIST_EDIT]: [{ action_index: LIST_EDIT_OF_EDIT }],
        [LIST_EDIT_OF_EDIT]: [{ action_index: LIST_ROOT }]
    };
    return children[args[0]] || [];
}

function matchingEditRows(args, edits){
    return edits
        .filter(row => row.market_action_index === args[0] && row.status === args[1])
        .sort((a, b) => a.action_index - b.action_index)
        .map(row => ({
            expiration: null,
            allow_list: row.allow_list,
            block_list: row.block_list
        }));
}

function stubMarketQueries(db, kind, fixtures){
    sinon.stub(db, 'doQuery').callsFake((query, args) => {
        const sql = query.replace(/\s+/g, ' ');
        if(new RegExp(`FROM ${kind}s [os] INNER JOIN ${kind}_statuses`, 'i').test(sql)){
            return Promise.resolve(matchingMarketRows(sql, args, fixtures));
        }
        if(/^SELECT action_index FROM lists WHERE list_action_index=\?/i.test(sql)){
            return Promise.resolve(childListRows(args, fixtures.listParentsRead));
        }
        const editAlias = kind === 'order' ? 'o' : 's1';
        if(new RegExp(`FROM ${kind}_edits ${editAlias} INNER JOIN index_statuses`, 'i').test(sql)){
            return Promise.resolve(matchingEditRows(args, fixtures.edits));
        }
        return Promise.resolve([]);
    });
}

function dbWithMarkets(kind){
    const config = getTestConfig();
    const util = new Utility();
    const db = new Database('127.0.0.1', 3306, 'xchain_btc_regtest', 'u', 'p', { config, util });
    const candidateIndexes = [];
    const listParentsRead = [];
    const fixtures = {
        markets: marketRows(),
        statuses: statusRows(),
        edits: editRows(),
        candidateIndexes,
        listParentsRead
    };
    stubMarketQueries(db, kind, fixtures);
    db._candidateIndexes = candidateIndexes;
    db._listParentsRead = listParentsRead;
    return db;
}

afterEach(function () { sinon.restore(); });

for(const testCase of [
    { kind: 'order', lookup: getOpenOrdersByList, editMethod: 'getOrderEdits' },
    { kind: 'swap', lookup: getOpenSwapsByList, editMethod: 'getSwapEdits' }
]){
    it(`finds open ${testCase.kind}s whose effective lists resolve to the changed root`, async function () {
        const db = dbWithMarkets(testCase.kind);
        const editSpy = sinon.spy(db, testCase.editMethod);

        const indexes = await testCase.lookup(db, LIST_ROOT);

        assert.deepStrictEqual(indexes, [10, 20, 30, 70, 80, 90]);
        assert.deepStrictEqual(db._candidateIndexes, [10, 20, 30, 40, 50, 70, 80, 90]);
        assert.deepStrictEqual(db._listParentsRead, [LIST_ROOT, LIST_EDIT, LIST_EDIT_OF_EDIT]);
        assert.ok(editSpy.calledWith(40), 'the 0 edit candidate must be resolved and removed');
        assert.ok(editSpy.calledWith(50), 'the invalid edit candidate must be resolved and ignored');
        assert.ok(!editSpy.calledWith(60), 'a market whose latest status is not open must be excluded');
    });
}

for(const kind of ['order', 'swap']){
    it(`finds and deduplicates open ${kind}s whose token lists resolve to the changed root`, async function () {
        const db = { doQuery: sinon.stub().resolves([
            { action_index: 20 },
            { action_index: 10 },
            { action_index: 20 }
        ]) };

        const indexes = await getOpenMarketsByTokenList(db, LIST_ROOT, kind);

        assert.deepStrictEqual(indexes, [20, 10]);
        sinon.assert.calledOnceWithExactly(db.doQuery, sinon.match((query) => {
            const sql = query.replace(/\s+/g, ' ');
            assert.match(sql, /WITH RECURSIVE list_refs\(action_index\) AS \( SELECT action_index FROM lists WHERE action_index=\?/);
            assert.match(sql, /UNION DISTINCT SELECT ed\.action_index FROM lists ed/);
            assert.match(sql, /INNER JOIN list_refs parent ON \(ed\.list_action_index=parent\.action_index\)/);
            assert.match(sql, new RegExp(`FROM ${kind}s m`));
            assert.match(sql, new RegExp(`INNER JOIN ${kind}_statuses ms`));
            assert.match(sql, new RegExp(`ms\\.${kind}_action_index=m\\.action_index`));
            assert.match(sql, new RegExp(`FROM ${kind}_statuses l`));
            assert.match(sql, new RegExp(`l\\.${kind}_action_index=m\\.action_index`));
            assert.match(sql, /st\.status='open'/);
            assert.match(sql, /INNER JOIN tokens tk ON \(tk\.tick_id IN \(m\.give_tick_id, m\.get_tick_id\)\)/);
            assert.match(sql, /tk\.allow_list IN \(SELECT action_index FROM list_refs\)/);
            assert.match(sql, /tk\.block_list IN \(SELECT action_index FROM list_refs\)/);
            return true;
        }), [LIST_ROOT]);
    });
}

it('rejects an unknown token-list market kind before querying', async function () {
    const db = { doQuery: sinon.stub() };

    await assert.rejects(
        getOpenMarketsByTokenList(db, LIST_ROOT, 'trade'),
        /invalid market kind/
    );

    sinon.assert.notCalled(db.doQuery);
});
