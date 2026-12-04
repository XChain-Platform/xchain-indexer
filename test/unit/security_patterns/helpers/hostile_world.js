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
 * test/unit/security_patterns/helpers/hostile_world.js
 *
 * A real Actions instance over the permissive mock database, where every database call a
 * handler makes is also run through the real Database method over the strict binder. The
 * mock answer keeps the handler going deep; the shadow run says whether the real method
 * would have sent the server a statement it refuses inside the block transaction.
 *
 ********************************************************************/

'use strict';

const sinon = require('sinon');

const { createMockIndexer, createTokenInfo } = require('../../../fixtures/mocks');
const Utility               = require('../../../../src/utility');
const Database              = require('../../../../src/db');
const ProtocolChanges       = require('../../../../src/protocol_changes.js');
const Actions               = require('../../../../src/actions/index');
const Mapper                = require('../../../../src/chain/mapper.js');
const { StrictBindError, checkStatement } = require('./strict_binder.js');
const { addressFor }      = require('./wire_vectors.js');

// Every gate active (regtest genesis); the mainnet tip, where unarmed gates are off; and
// testnet history before its armed thresholds, which a replaying node still has to process.
// The block profile holds an open block transaction, as the block loop does, so handlers that
// write in bulk only inside one take that path.
const PROFILES = Object.freeze({
    regtest:         { network: 'regtest', coin: 'BTC',  height: 100,     time: 1800000000 },
    regtest_block:   { network: 'regtest', coin: 'BTC',  height: 100,     time: 1800000000, inBlock: true },
    regtest_doge:    { network: 'regtest', coin: 'DOGE', height: 100,     time: 1800000000 },
    mainnet:         { network: 'mainnet', coin: 'BTC',  height: 960000,  time: 1800000000 },
    mainnet_doge:    { network: 'mainnet', coin: 'DOGE', height: 6000000, time: 1800000000 },
    testnet_history: { network: 'testnet', coin: 'BTC',  height: 1000,    time: 1700000000 },
    testnet_doge:    { network: 'testnet', coin: 'DOGE', height: 1000,    time: 1700000000 },
});

// Connection and transaction verbs the shadow never replays.
const NOT_SHADOWED = new Set(['getConnection', 'releaseConnection', 'beginTransaction', 'commitTransaction',
    'rollbackTransaction', 'currentTxEpoch', 'runInTxEpoch', 'doQuery', 'doQueryStrict', 'constructor']);

// An index lookup answers one id per distinct value, so writers that batch several ids build
// every row of a multi-row statement the way a real store makes them.
function lookupId(args){
    let h = 0;
    for(const ch of JSON.stringify(args || [])) h = (h * 31 + ch.charCodeAt(0)) % 1000003;
    return h + 1;
}

function fakeResult(sql, args){
    const text = String(sql || '').trim();
    if(/^SELECT\s+id\s+FROM\s+index_/i.test(text)) return [{ id: lookupId(args) }];
    if(/^(SELECT|SHOW|WITH)\b/i.test(text)) return [];
    return { affectedRows: 1, insertId: 1, warningStatus: 0 };
}

function shadowDatabase(config, util){
    const db = new Database('127.0.0.1', 3306, 'xchain_btc_regtest', 'u', 'p', { config, util });
    const run = async (sql, args) => { checkStatement(sql, args); return fakeResult(sql, args); };
    db.doQuery = run;
    db.doQueryStrict = run;
    return db;
}

// A permissive answer for a real Database method the mock does not define.
function autoAnswer(name){
    if(/Id$/.test(name)) return 1;
    if(/^(is|has|can|should)[A-Z]/.test(name)) return false;
    if(/^(get|find|read|load|list|lookup)[A-Z]/.test(name)) return null;
    return undefined;
}

function cloneArg(a){
    if(a && typeof a === 'object' && !Array.isArray(a) && !Buffer.isBuffer(a) && Object.getPrototypeOf(a) === Object.prototype)
        return Object.assign({}, a);
    return Array.isArray(a) ? a.slice() : a;
}

function withTimeout(promise, ms){
    let timer;
    return Promise.race([promise, new Promise((resolve) => { timer = setTimeout(resolve, ms); })])
        .finally(() => clearTimeout(timer));
}

// Whether a call carries the hostile text as a value of its own, not only inside the raw
// wire string every action row records.
function carries(args, needle){
    if(!needle) return false;
    return args.some((a) => (typeof a === 'string' && a.includes(needle) && !a.includes('|')) ||
        (a && typeof a === 'object' && !Buffer.isBuffer(a) &&
         Object.entries(a).some(([k, v]) => k !== 'TX_DATA' && typeof v === 'string' && v.includes(needle))));
}

// Answers that let a handler past its existence checks: a known token with supply and a
// funded SOURCE, so hostile values reach the validation and settlement that read them. A tick
// ISSUE could never register (past the length rule, or holding a delimiter) does not exist.
function deepen(mock, owner, maxTick){
    const issuable = (tick) => String(tick).length <= maxTick && !/[|;]/.test(String(tick));
    mock.getTokenInfo = sinon.stub().callsFake(async (tick) => !issuable(tick) ? null : createTokenInfo({ TICK: String(tick),
        TICK_ID: String(tick) === 'TEST' ? 1 : 2, DECIMALS: 8, MAX_SUPPLY: '1000000000',
        MAX_MINT: '1000000000', SUPPLY: '1000000', OWNER: owner }));
    mock.getAddressBalances = sinon.stub().resolves({ 1: '100000000', 2: '100000000' });
}

// The handler-facing database: mock answers, a shadow run per call, reach and hits recorded.
function instrument(mock, shadow, probe){
    return new Proxy(mock, {
        get(target, prop){
            const own = target[prop];
            // A statement a handler builds itself goes to the strict binder as written.
            if(prop === 'doQuery' || prop === 'doQueryStrict'){
                return async function(sql, args){
                    try { checkStatement(sql, args); }
                    catch(e){ if(e instanceof StrictBindError) probe.hits.push({ method: prop, error: e.message }); }
                    return own.apply(target, [sql, args]);
                };
            }
            const real = typeof prop === 'string' && !NOT_SHADOWED.has(prop) ? Database.prototype[prop] : undefined;
            if(typeof real !== 'function') return own;
            const answer = typeof own === 'function' ? own : async () => autoAnswer(prop);
            return async function(...args){
                const carriesNeedle = carries(args, probe.needle);
                if(carriesNeedle) probe.reached.add(prop);
                let shadowAnswer;
                try {
                    shadowAnswer = await withTimeout(real.apply(shadow, args.map(cloneArg)), 2000);
                } catch(e){
                    // Any throw is a halt: the shadow answers every statement, so no wire
                    // reaches a throw here unless the real method refuses what it was handed.
                    probe.hits.push({ method: prop, error: e instanceof StrictBindError ? e.message :
                        'database method throws: [' + (e && e.name) + '] ' + String(e && e.message).slice(0, 160) });
                }
                // A mock that answers null, or an object, where the real method answers false or
                // a list would send the handler down a path no database can produce; take the
                // real shape.
                const mocked = await answer.apply(target, args);
                const unreal = mocked === null || mocked === undefined || Array.isArray(mocked) !== Array.isArray(shadowAnswer);
                return unreal && shadowAnswer !== undefined ? shadowAnswer : mocked;
            };
        },
    });
}

function buildWorld(profileName){
    const profile = PROFILES[profileName];
    const indexer = createMockIndexer();
    indexer.util = indexer.util || new Utility();
    // Utility reads its own config copy, so both carry the profile's chain.
    for(const config of [indexer.config, indexer.util.config]){
        config.NETWORK = profile.network;
        config.COIN = profile.coin;
    }
    indexer.decoderDb.getBlockTime = sinon.stub().resolves(profile.time);
    const source = addressFor(profile.network, profile.coin, 0x11);
    const destination = addressFor(profile.network, profile.coin, 0x22);
    deepen(indexer.indexerDb, source, Number(indexer.config.MAX_TICK_LENGTH) || 250);
    if(profile.inBlock){
        const mock = indexer.indexerDb;
        mock.transactionConnection = {};
        mock._sendBulkStatements = true;
        mock.doQuery = mock.doQueryStrict = sinon.stub().callsFake(async (sql, args) => fakeResult(sql, args));
    }
    const probe = { needle: null, reached: new Set(), hits: [] };
    const shadow = shadowDatabase(indexer.config, indexer.util);
    indexer.indexerDb = instrument(indexer.indexerDb, shadow, probe);
    // The real mapper, so the mapping rows every handler writes go through the shadow too.
    indexer.mapper = new Mapper(indexer);
    indexer.protocolChanges = new ProtocolChanges(indexer);
    const actions = new Actions(indexer);
    return { indexer, actions, probe, profile, source, destination };
}

// One decoded transaction through the block loop's own per-transaction entry.
async function runWire(world, data, needle, seq){
    world.probe.needle = needle;
    world.probe.reached = new Set();
    world.probe.hits = [];
    const tx = { source: world.source, destination: world.destination,
        amount: '0.00000000', tx_hash: seq.toString(16).padStart(64, '0'), vout: 0,
        block_index: world.profile.height, block_time: world.profile.time, data };
    let thrown = null; let out = null;
    try { out = await world.actions.processTransaction(tx); } catch(e){ thrown = e; }
    sinon.resetHistory();
    return { thrown, status: out && out.STATUS, reached: [...world.probe.reached], hits: world.probe.hits.slice() };
}

module.exports = { PROFILES, buildWorld, runWire };
