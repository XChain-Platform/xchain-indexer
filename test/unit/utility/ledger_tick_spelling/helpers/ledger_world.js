'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// An in-memory ledger behind the real writer: createLedgerChangeRecord and its wrappers run
// unchanged, and doQuery answers the upsert and bulk SEND statements against three plain
// tables.

const Utility = require('../../../../../src/utility.js');
const misc = require('../../../../../src/db/misc/index.js');
const ledgerChecks = require('../../../../../src/db/database/ledger_checks.js');

// FOO and the gas tick, each reachable by any case of its name or by its canonical caret.
const FOO_ID = 7;
const GAS_ID = 1;
const SPELLINGS = new Map([['foo', FOO_ID], ['xchain', GAS_ID]]);

function resolveTick(tick){
    let s = String(tick);
    if(s === '^' + FOO_ID) return FOO_ID;
    if(s === '^' + GAS_ID) return GAS_ID;
    return SPELLINGS.has(s.toLowerCase()) ? SPELLINGS.get(s.toLowerCase()) : null;
}

const LEDGER_TABLE = /\b(credits|debits|escrows)\b/;

function answerLedger(tables, sql, args){
    let rows = tables[(sql.match(LEDGER_TABLE) || [])[1]];
    if(/^\s*SELECT action_index FROM (credits|debits) WHERE action_index=\? LIMIT 1/.test(sql))
        return rows.filter((r) => r.action_index === args[0]).slice(0, 1);
    if(/^\s*SELECT/i.test(sql)){
        let [ai, aid, tid] = args;
        return rows.filter((r) => r.action_index === ai && r.address_id === aid && r.tick_id === tid);
    }
    if(/^\s*UPDATE/i.test(sql)){
        let [amount, ai, aid, tid] = args;
        rows.filter((r) => r.action_index === ai && r.address_id === aid && r.tick_id === tid)
            .forEach((r) => { r.amount = amount; });
        return { affectedRows: 1 };
    }
    for(let i = 0; i < args.length; i += 4)
        rows.push({ amount: args[i], action_index: args[i + 1], address_id: args[i + 2], tick_id: args[i + 3] });
    return { affectedRows: args.length / 4 };
}

function ledgerWorld({ network = 'regtest', coin = 'BTC', blockIndex = 100 } = {}){
    const util = new Utility();
    const tables = { credits: [], debits: [], escrows: [] };
    const addressIds = new Map();
    const tickerCalls = [];
    const addressCalls = [];
    const noop = async () => {};
    const db = {
        util,
        tables,
        addressIds,
        tickerCalls,
        addressCalls,
        config: { NETWORK: network, COIN: coin, GAS: 'XCHAIN' },
        blockIndex,
        async createTicker(tick){
            tickerCalls.push(String(tick));
            return resolveTick(tick);
        },
        // index_addresses.address is case-insensitive, so case variants share one id.
        async createAddress(address){
            if(util.isNull(address)) return null;
            addressCalls.push(String(address));
            let key = String(address).toLowerCase();
            if(!addressIds.has(key)) addressIds.set(key, addressIds.size + 1);
            return addressIds.get(key);
        },
        async getTokenDecimalPrecision(){ return 8; },
        async doQuery(sql, args){
            if(LEDGER_TABLE.test(sql) && !/\bbalances\b/.test(sql)) return answerLedger(tables, sql, args);
            return /^\s*SELECT/i.test(sql) ? [] : { affectedRows: 0 };
        },
        createFeeRecord: noop,
        updateBalances: noop,
        updateTokens: noop,
        createOrderStatus: noop,
        createSwapStatus: noop,
        createAirdrop: noop,
        createDividend: noop
    };
    db.createLedgerChangeRecord = misc.createLedgerChangeRecord.bind(db);
    db.createCredit = ledgerChecks.createCredit.bind(db);
    db.createDebit = ledgerChecks.createDebit.bind(db);
    db.createEscrow = ledgerChecks.createEscrow.bind(db);
    return db;
}

// The summed amount and row count one table holds for an address name and a tick id.
function held(db, table, address, tickId){
    let addressId = db.addressIds.get(String(address).toLowerCase());
    let rows = db.tables[table].filter((r) => r.address_id === addressId && r.tick_id === tickId);
    let amount = rows.reduce((acc, r) => db.util.bcadd(acc, r.amount, 18), '0');
    return { rows: rows.length, amount: Number(amount) };
}

module.exports = { FOO_ID, GAS_ID, ledgerWorld, held };
