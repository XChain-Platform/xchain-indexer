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
 * test/unit/security_patterns/helpers/pass_world.js
 *
 * The per-block passes the block loop runs, read by running its own pass sequence against
 * recording stand-ins, and a measure of each pass's work for a given number of due rows:
 * the real Utility pass over the real Database methods, whose statements answer that many
 * generic rows (fewer where the statement carries a LIMIT).
 *
 ********************************************************************/

'use strict';

const fs                  = require('fs');
const { getTestConfig } = require('../../../fixtures/config');
const Utility           = require('../../../../src/utility');
const Database          = require('../../../../src/db');
const blockPasses       = require('../../../../src/XChainIndexer/block_passes.js');

const PASS_STEPS = ['runOpeningPasses', 'runSettlementPasses', 'runCrossChainPasses', 'runRewardPasses', 'runClosingPasses'];

class WorkBudgetExceeded extends Error {}

// A callable that answers every property with another recorder and every call with an empty
// list whose other properties are recorders too, so a chained call on a result still runs.
function recorder(calls, name){
    return new Proxy(function(){}, {
        get(t, p){ return (p === 'then' || typeof p === 'symbol') ? undefined : recorder(calls, name + '.' + String(p)); },
        apply(){ calls.push(name); return emptyResult(calls, name); },
    });
}

function emptyResult(calls, name){
    return new Proxy([], { get(t, p){
        if(p in t) return t[p];
        return (p === 'then' || typeof p === 'symbol') ? undefined : recorder(calls, name + '().' + String(p));
    } });
}

// Every awaited call in the block-pass module. The source is the block loop's own ordered
// registry: a new call is cataloged regardless of its receiver or method spelling.
function catalogPasses(){
    const source = fs.readFileSync(require.resolve('../../../../src/XChainIndexer/block_passes.js'), 'utf8');
    const pattern = /await\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(/g;
    return [...new Set([...source.matchAll(pattern)].map((match) => match[1]))];
}

// Run every exported pass step too. A throw can stop later calls from executing even when
// the structural catalog saw them, so both views are part of the result.
async function enumeratePasses(){
    const calls = [];
    const util = new Proxy({}, { get(t, p){
        if(typeof p !== 'string' || p === 'then') return undefined;
        return () => { calls.push(p); return Promise.resolve([]); };
    } });
    const self = new Proxy({ util, config: { NETWORK: 'regtest', COIN: 'BTC' } }, { get(t, p){
        if(p in t) return t[p];
        return (p === 'then' || typeof p === 'symbol') ? undefined : recorder(calls, 'this.' + String(p));
    } });
    const blk = { blockToParse: 100, blockTime: 1800000000, rawBlockTime: 1800000000, blockTransactions: [] };
    const threw = [];
    for(const step of PASS_STEPS){
        try { await blockPasses[step].call(self, blk); } catch(e){ threw.push(step + ': ' + e.message); }
    }
    const catalog = catalogPasses();
    return { catalog, passes: catalog.filter((name) => name.startsWith('this.util.')).map((name) => name.slice(10)), threw };
}

function row(i){
    return new Proxy({}, { get(t, p){
        if(p === 'then' || p === 'toJSON' || typeof p === 'symbol') return undefined;
        return i + 1;
    } });
}

const ROWS = [];
function rows(count){
    while(ROWS.length < count) ROWS.push(row(ROWS.length));
    return ROWS.slice(0, count);
}

function limitOf(text, args, n){
    const m = /LIMIT\s+(\?|\d+)\s*$/i.exec(text);
    if(!m) return n;
    const lim = Number(m[1] === '?' ? args[args.length - 1] : m[1]);
    return Number.isFinite(lim) ? Math.min(n, lim) : n;
}

// Synthetic actions dispatched plus statements run by one run of `pass` with n due rows.
async function measurePass(pass, n, budget){
    const util = new Utility();
    Object.assign(util.config, getTestConfig());
    const db = new Database('127.0.0.1', 3306, 'xchain_btc_regtest', 'u', 'p', { config: util.config, util });
    let work = 0; let rowsRead = 0;
    const spend = () => { if(++work > budget) throw new WorkBudgetExceeded('budget'); };
    // Rows handed back are not work in the comparison, but a pass that rereads the due set
    // per due row reads n squared of them; stop it there as over budget.
    const read = (list) => {
        rowsRead += list.length;
        if(rowsRead > budget * 40){ work = budget + 1; throw new WorkBudgetExceeded('rows'); }
        return list;
    };
    db.doQuery = db.doQueryStrict = async (sql, args = []) => {
        const text = String(sql).replace(/\s+/g, ' ').trim();
        if(/^SELECT id FROM index_/i.test(text)) return [{ id: 1 }];
        spend();
        if(!/^(SELECT|WITH)\b/i.test(text)) return { affectedRows: 1, insertId: 1 };
        if(/COUNT\(/i.test(text) && !/GROUP BY/i.test(text)) return [row(n - 1)];
        return read(rows(limitOf(text, args, n)));
    };
    const actions = new Proxy({ protocolChanges: { isEnabled: async () => true, isDefined: () => true } }, { get(t, p){
        if(p in t) return t[p];
        if(p === 'then' || typeof p === 'symbol') return undefined;
        return new Proxy(function(){}, { get(){ return async () => spend(); }, apply(){ spend(); return Promise.resolve(); } });
    } });
    let error = null;
    try { await util[pass](actions, db, 100, 1800000000); }
    catch(e){ if(!(e instanceof WorkBudgetExceeded)) error = e.message; }
    return { work, error, exceeded: work > budget };
}

module.exports = { catalogPasses, enumeratePasses, measurePass };
