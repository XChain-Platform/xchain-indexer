'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC, https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md.

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

const blockPasses  = require('../../../../src/XChainIndexer/block_passes.js');
const controllersVm = require('../../../../src/db/database/controllers_vm.js');
const creditQueries = require('../../../../src/db/credits/index.js');
const ledgerChecks = require('../../../../src/db/database/ledger_checks.js');
const tokenInfoQueries = require('../../../../src/db/issues/token_info.js');
const tokenQueries = require('../../../../src/db/tokens/index.js');
const tokenWriter = require('../../../../src/db/tokens/token_writer.js');
const sendPrefetch = require('../../../../src/actions/send/prefetch.js');
const { buildStateHashData } = require('../../../../src/consensus/state_hash.js');
const { txEpochStore } = require('../../../../src/db/shared.js');
const Utility = require('../../../../src/utility.js');

function tokenHarness(){
    const calls = [];
    const db = {
        util: {
            isNull: value => value === null || value === undefined || value === '',
        },
        async createTicker(tick){
            calls.push('createTicker:' + tick);
            return 7;
        },
        async doQuery(query){
            calls.push('query:' + query);
            return [];
        },
        async getTokenInfo(tick){
            calls.push('getTokenInfo:' + tick);
            return { TICK: tick, SUPPLY: '12' };
        },
        async createToken(data){
            calls.push('createToken:' + data.TICK);
        },
    };
    db.updateTokenInfo = ledgerChecks.updateTokenInfo;
    db.updateTokens = tokenQueries.updateTokens;
    return { db, calls };
}

// One block touching tick ALPHA (tick_id 7, 2 decimals) whose tokens.supply still holds
// the previous block's 10.00 while the ledger now sums to 15 - 4 + 2 = 13.00. The fake
// database keeps tokens.supply as real state: createToken (the per-action rebuild path)
// and the block refresh UPDATE both write it, and the state_hash token_supply class reads
// it back, so the preimage shows exactly which supply createBlock hashed.
function stateHashBlockHarness(){
    const tokenSupply = { 7: '10.00' };
    const preimages   = [];
    const statsRefreshes = [];
    const util = {
        isNull: value => value === null || value === undefined || value === '',
        bcsub: (left, right) => String(Number(left) - Number(right)),
        bcadd: (left, right, decimals) => (Number(left) + Number(right)).toFixed(decimals),
    };
    const db = {
        util,
        async createTicker(){ return 7; },
        async getStatusId(){ return 1; },
        // The per-action path derived supply from the ledger at action time.
        async getTokenInfo(tick){ return { TICK: tick, SUPPLY: '13.00' }; },
        async createToken(data){ tokenSupply[7] = data.SUPPLY; },
        async doQuery(query, params){
            if(query.includes('DISTINCT(x.tick_id)'))
                return [{ tick_id: 7, tick: 'ALPHA', decimals: 2 }];
            if(query.includes('FROM credits m')) return [{ tick_id: 7, s: '15' }];
            if(query.includes('FROM debits m'))  return [{ tick_id: 7, s: '4' }];
            if(query.includes('FROM escrows m')) return [{ tick_id: 7, s: '2' }];
            if(query === 'UPDATE tokens SET supply=? WHERE tick_id=?'){
                tokenSupply[params[1]] = params[0];
                return { affectedRows: 1 };
            }
            if(query.includes('t.supply AS supply FROM ('))
                return [{ tick: 'ALPHA', supply: tokenSupply[7] }];
            return [];
        },
        async createBlock(block_index){
            preimages.push(await buildStateHashData(db, block_index, { network: 'regtest', coin: 'BTC' }));
            return ['ledger', 'actions', 'contracts'];
        },
        async sanityCheck(){},
        async refreshStatsForBlock(block){ statsRefreshes.push(block); },
    };
    db.updateTokenInfo = ledgerChecks.updateTokenInfo;
    db.updateTokens    = tokenQueries.updateTokens;
    db.refreshTokenSuppliesForBlock = tokenQueries.refreshTokenSuppliesForBlock;
    const indexer = {
        actions: {},
        config: {},
        util: { async processMarketUpdates(){} },
        indexerDb: db,
    };
    return { db, indexer, preimages, statsRefreshes };
}

function refreshOrderHarness(){
    const calls = [];
    const updates = [];
    const indexerDb = {
        util: {
            isNull: value => value === null || value === undefined || value === '',
            bcsub: (left, right) => String(Number(left) - Number(right)),
            bcadd: (left, right, decimals) => (Number(left) + Number(right)).toFixed(decimals),
        },
        async createBlock(){
            calls.push('block');
            return ['ledger', 'actions', 'contracts'];
        },
        async doQuery(query, params){
            const sumQueries = {
                'FROM credits m': ['refresh:credits', '15'],
                'FROM debits m': ['refresh:debits', '4'],
                'FROM escrows m': ['refresh:escrows', '2'],
            };
            if(query.includes('DISTINCT(x.tick_id)')){
                calls.push('refresh:touched');
                assert.deepStrictEqual(params, [501, 501, 501]);
                return [{ tick_id: 7, tick: 'ALPHA', decimals: 2 }];
            }
            for(const [fragment, [name, sum]] of Object.entries(sumQueries)){
                if(query.includes(fragment)){
                    calls.push(name);
                    return [{ tick_id: 7, s: sum }];
                }
            }
            if(query === 'UPDATE tokens SET supply=? WHERE tick_id=?'){
                calls.push('refresh:update');
                updates.push(params);
                return { affectedRows: 1 };
            }
            assert.fail('Unexpected query: ' + query);
        },
        async sanityCheck(block){ calls.push('sanity:' + block); },
        async refreshStatsForBlock(block){ calls.push('stats:' + block); },
    };
    indexerDb.refreshTokenSuppliesForBlock = tokenQueries.refreshTokenSuppliesForBlock;
    return {
        calls,
        updates,
        indexer: {
            actions: {},
            config: {},
            util: { async processMarketUpdates(){ calls.push('markets'); } },
            indexerDb,
        },
    };
}

function clone(value){
    return JSON.parse(JSON.stringify(value));
}

// A statement-backed ledger projection used twice for every history: legacy mode refreshes
// tokens.supply after each action, while deferred mode runs the production block refresh.
// Both answer explicit supply reads through the production getTokenSupply implementation.
function projectionHarness(decimals, initialState){
    const util = new Utility({ COIN: 'BTC', NETWORK: 'regtest' });
    const state = initialState || {
        actions: [], credits: [], debits: [], escrows: [], issues: [], destroys: [],
        verdicts: [], tokenSupply: '0', answers: [],
    };
    const tick = 'R' + decimals;
    const db = {
        util,
        config: { NETWORK: 'regtest', COIN: 'BTC' },
        async createTicker(){ return decimals; },
        async getTokenDecimalPrecision(){ return decimals; },
        async doQuery(query, args = []){
            if(query.includes('DISTINCT(x.tick_id)')){
                const block = Number(args[0]);
                const actionIds = new Set(state.actions
                    .filter(row => Number(row.block_index) === block)
                    .map(row => Number(row.action_index)));
                const touched = [...state.credits, ...state.debits, ...state.escrows]
                    .some(row => actionIds.has(Number(row.action_index)));
                return touched ? [{ tick_id: decimals, tick, decimals }] : [];
            }
            const tableMatch = query.match(/FROM\s+(credits|debits|escrows)\s+m/i);
            if(tableMatch){
                const table = tableMatch[1].toLowerCase();
                const live = new Set(state.actions.map(row => Number(row.action_index)));
                const rows = state[table].filter(row => live.has(Number(row.action_index)));
                const sum = rows.reduce((total, row) => util.bcadd(total, row.amount, 18), '0');
                if(/\bAS\s+s\b/i.test(query))
                    return rows.length ? [{ tick_id: decimals, s: sum }] : [];
                return [{ [table]: rows.length ? sum : null }];
            }
            if(query === 'UPDATE tokens SET supply=? WHERE tick_id=?'){
                state.tokenSupply = String(args[0]);
                return { affectedRows: 1 };
            }
            throw new Error('projection harness: unexpected query: ' + query.replace(/\s+/g, ' ').trim());
        },
        async getTokenInfo(){
            return { TICK: tick, DECIMALS: decimals, SUPPLY: await db.getTokenSupply(tick) };
        },
        async createToken(data){ state.tokenSupply = String(data.SUPPLY); },
    };
    db.getTokenSupply = creditQueries.getTokenSupply;
    db.updateTokenInfo = ledgerChecks.updateTokenInfo;
    db.updateTokens = tokenQueries.updateTokens;
    db.refreshTokenSuppliesForBlock = tokenQueries.refreshTokenSuppliesForBlock;
    return { db, state, tick, decimals };
}

function decimalAmount(atoms, decimals){
    if(decimals === 0)
        return String(atoms);
    let digits = String(atoms).padStart(decimals + 1, '0');
    return digits.slice(0, -decimals) + '.' + digits.slice(-decimals);
}

function randomHistory(seed, decimals, count){
    let x = seed >>> 0;
    const next = () => {
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
        return x >>> 0;
    };
    const kinds = ['issue', 'mint', 'send', 'destroy', 'escrow', 'refund'];
    const events = [{ kind: 'issue', amount: decimalAmount(900000000000000001n, 18) }];
    for(let i = 1; i < count; i++){
        const kind = i < kinds.length ? kinds[i] : kinds[next() % kinds.length];
        events.push({ kind, amount: decimalAmount(BigInt(1 + (next() % 1000000)), 18) });
    }
    return events;
}

async function applyProjectionEvent(run, event, block, actionIndex, refreshEachAction){
    const { state, decimals, tick } = run;
    state.actions.push({ action_index: actionIndex, block_index: block });
    const row = { action_index: actionIndex, tick_id: decimals, amount: event.amount };
    if(event.kind === 'issue' || event.kind === 'mint'){
        state.issues.push({ action_index: actionIndex, tick, decimals });
        state.credits.push(row);
    } else if(event.kind === 'send'){
        state.debits.push(row);
        state.credits.push(row);
    } else if(event.kind === 'destroy'){
        state.destroys.push({ action_index: actionIndex, tick, amount: event.amount });
        state.debits.push(row);
    } else if(event.kind === 'escrow'){
        state.debits.push(row);
        state.escrows.push(row);
    } else if(event.kind === 'refund'){
        state.credits.push(row);
        state.escrows.push({ ...row, amount: '-' + event.amount });
    }
    state.verdicts.push({ action_index: actionIndex, status: 'valid', kind: event.kind });
    state.answers.push(String(await run.db.getTokenSupply(tick)));
    if(refreshEachAction)
        state.tokenSupply = state.answers[state.answers.length - 1];
}

async function closeProjectionBlock(run, block, refreshEachAction){
    if(!refreshEachAction)
        await run.db.refreshTokenSuppliesForBlock(block);
}

function projectionDigest(state){
    return crypto.createHash('sha256').update(JSON.stringify(state)).digest('hex');
}

function assertProjectionEqual(legacy, deferred, label){
    assert.deepStrictEqual(deferred.state, legacy.state, label + ': stored rows, verdicts and answers');
    assert.strictEqual(projectionDigest(deferred.state), projectionDigest(legacy.state), label + ': hash');
}

async function assertRandomHistoryEquivalence(){
    for(const decimals of [8, 18]){
        const events = randomHistory(0x51a7 + decimals, decimals, 72);
        let legacy = projectionHarness(decimals);
        let deferred = projectionHarness(decimals);
        let actionIndex = 1;

        // Three blocks, including a rollback from the middle of block two followed by
        // alternative actions. The rollback rebuild uses the production updateTokens path.
        for(let block = 700; block < 703; block++){
            const blockEvents = events.slice((block - 700) * 24, (block - 699) * 24);
            for(let offset = 0; offset < blockEvents.length; offset++){
                if(block === 701 && offset === 10){
                    const keep = actionIndex - 3;
                    for(const run of [legacy, deferred]){
                        for(const table of ['actions', 'credits', 'debits', 'escrows', 'issues', 'destroys'])
                            run.state[table] = run.state[table].filter(row => Number(row.action_index) < keep);
                        run.state.verdicts = run.state.verdicts.filter(row => Number(row.action_index) < keep);
                        run.state.answers.length = run.state.verdicts.length;
                        await run.db.updateTokens([run.tick], true, block);
                    }
                    actionIndex = keep;
                }
                await applyProjectionEvent(legacy, blockEvents[offset], block, actionIndex, true);
                await applyProjectionEvent(deferred, blockEvents[offset], block, actionIndex, false);
                actionIndex++;
            }
            await closeProjectionBlock(legacy, block, true);
            await closeProjectionBlock(deferred, block, false);
            assertProjectionEqual(legacy, deferred, decimals + ' decimals block ' + block);

            // Recreate both database objects from persisted rows after block 700. No process
            // memory is allowed to carry the projection into the next block.
            if(block === 700){
                legacy = projectionHarness(decimals, clone(legacy.state));
                deferred = projectionHarness(decimals, clone(deferred.state));
            }
        }

        // Process a losing branch, roll it away, then compare the replacement branch with a
        // fresh run from the common snapshot.
        const commonLegacy = clone(legacy.state);
        const commonDeferred = clone(deferred.state);
        const forkAction = actionIndex;
        const losing = randomHistory(0xbad + decimals, decimals, 8).slice(1);
        for(const event of losing){
            await applyProjectionEvent(legacy, event, 703, actionIndex, true);
            await applyProjectionEvent(deferred, event, 703, actionIndex++, false);
        }
        await closeProjectionBlock(legacy, 703, true);
        await closeProjectionBlock(deferred, 703, false);
        assertProjectionEqual(legacy, deferred, decimals + ' decimals losing branch');

        legacy = projectionHarness(decimals, commonLegacy);
        deferred = projectionHarness(decimals, commonDeferred);
        actionIndex = forkAction;
        const freshLegacy = projectionHarness(decimals, clone(commonLegacy));
        const freshDeferred = projectionHarness(decimals, clone(commonDeferred));
        const replacement = randomHistory(0x600d + decimals, decimals, 9).slice(1);
        for(const event of replacement){
            for(const [run, perAction] of [[legacy, true], [deferred, false],
                                           [freshLegacy, true], [freshDeferred, false]])
                await applyProjectionEvent(run, event, 703, actionIndex, perAction);
            actionIndex++;
        }
        for(const [run, perAction] of [[legacy, true], [deferred, false],
                                       [freshLegacy, true], [freshDeferred, false]])
            await closeProjectionBlock(run, 703, perAction);
        assertProjectionEqual(legacy, deferred, decimals + ' decimals replacement branch');
        assertProjectionEqual(freshLegacy, freshDeferred, decimals + ' decimals fresh replacement');
        assert.deepStrictEqual(deferred.state, freshDeferred.state, decimals + ' decimals reorg versus fresh sync');
    }
}

async function sendHistoryReadCount(historyRows){
    let supplyReads = 0;
    let supplyRowsRead = 0;
    const util = {
        isNull: value => value === null || value === undefined || value === '',
        isNumeric: value => value !== null && value !== '' && !Number.isNaN(Number(value)),
    };
    const db = {
        util,
        async createTicker(tick){ return tick === 'ALPHA' ? 7 : 8; },
        async doQuery(query){
            if(/FROM\s+xbridges\s+x/i.test(query)) return [];
            if(/FROM\s+issues\s+i/i.test(query)) return [{
                action_index: 1, tick: query.includes('i.tick_id=?') ? 'ALPHA' : 'XCHAIN',
                decimals: 8, owner: 'owner',
            }];
            throw new Error('send read-count harness: unexpected query');
        },
        async getTokenSupply(){ supplyReads++; supplyRowsRead += historyRows; return '100'; },
        async getAddressPreferences(){ return {}; },
        async getGatedPackThresholds(){ return []; },
        async getAddressBalances(){ return {}; },
        async isActionAllowed(){ return true; },
    };
    db.getTokenInfo = tokenInfoQueries.getTokenInfo;
    const handler = {
        config: { NETWORK: 'regtest', COIN: 'BTC', GAS: 'XCHAIN' },
        util,
        indexerDb: db,
    };
    const data = { SOURCE: 'source', BLOCK_INDEX: 900, ACTION_INDEX: 42, BLOCK_TIME: 1 };
    await sendPrefetch.prefetchSendContext.call(handler, [['ALPHA', '1', 'destination']], data);
    await sendPrefetch.loadSourceContext.call(handler, data);
    return { historyRows, supplyReads, supplyRowsRead };
}

function vmProjectionHarness(decimals, initialState){
    const util = new Utility({ COIN: 'BTC', NETWORK: 'regtest' });
    const state = initialState || {
        actions: [], credits: [], debits: [], escrows: [],
        tokenSupply: '0', tokenExists: false, answers: [],
    };
    const tick = 'VM' + decimals;
    const db = {
        util,
        config: { NETWORK: 'regtest', COIN: 'BTC' },
        blockIndex: null,
        _vmSnapshotMemo: null,
        async createTicker(){ return decimals; },
        async getTokenDecimalPrecision(){ return decimals; },
        async doQuery(query, args = []){
            if(query.startsWith('SELECT (SELECT') && query.includes('AS credits') &&
               query.includes('AS debits') && query.includes('AS escrows')){
                const current = query.includes('a.block_index=?');
                const stride = current ? 3 : 2;
                const answer = {};
                for(const [offset, table] of ['credits', 'debits', 'escrows'].entries()){
                    const tickId = Number(args[offset * stride]);
                    const block = Number(args[offset * stride + 1]);
                    const action = current ? Number(args[offset * stride + 2]) : null;
                    const actions = new Map(state.actions.map(row => [Number(row.action_index), row]));
                    const rows = state[table].filter(row => {
                        const parent = actions.get(Number(row.action_index));
                        if(!parent || Number(row.tick_id) !== tickId) return false;
                        if(current)
                            return Number(parent.block_index) === block && Number(row.action_index) < action;
                        return Number(parent.block_index) < block;
                    });
                    answer[table] = rows.length
                        ? rows.reduce((total, row) => util.bcadd(total, row.amount, 18), '0')
                        : null;
                }
                return [answer];
            }
            if(query.includes('DISTINCT(x.tick_id)')){
                const ids = new Set(state.actions.filter(row => Number(row.block_index) === Number(args[0]))
                    .map(row => Number(row.action_index)));
                const touched = [...state.credits, ...state.debits, ...state.escrows]
                    .some(row => ids.has(Number(row.action_index)));
                return touched ? [{ tick_id: decimals, tick, decimals }] : [];
            }
            const fullMatch = query.match(/FROM\s+(credits|debits|escrows)\s+m/i);
            if(fullMatch){
                const table = fullMatch[1].toLowerCase();
                const live = new Map(state.actions.map(row => [Number(row.action_index), row]));
                let rows = state[table].filter(row => live.has(Number(row.action_index)));
                if(args.length > 1)
                    rows = rows.filter(row => Number(live.get(Number(row.action_index)).block_index) <= Number(args[1]));
                if(args.length > 2)
                    rows = rows.filter(row => Number(row.action_index) < Number(args[2]));
                const sum = rows.reduce((total, row) => util.bcadd(total, row.amount, 18), '0');
                if(/\bAS\s+s\b/i.test(query))
                    return rows.length ? [{ tick_id: decimals, s: sum }] : [];
                return [{ [table]: rows.length ? sum : null }];
            }
            if(query === 'UPDATE tokens SET supply=? WHERE tick_id=?'){
                state.tokenSupply = String(args[0]);
                state.tokenExists = true;
                return { affectedRows: 1 };
            }
            if(query.includes('FROM issues i')) return [];
            throw new Error('VM projection harness: unexpected query: ' + query.replace(/\s+/g, ' ').trim());
        },
        async getTokenInfo(){
            return { TICK: tick, DECIMALS: decimals, SUPPLY: await db.getTokenSupply(tick) };
        },
        async createToken(data){
            state.tokenExists = true;
            state.tokenSupply = String(data.SUPPLY);
        },
    };
    db.getTokenSupply = creditQueries.getTokenSupply;
    db.getTokenSupplyForVm = controllersVm.getTokenSupplyForVm;
    db.updateTokenInfo = ledgerChecks.updateTokenInfo;
    db.updateTokens = tokenQueries.updateTokens;
    db.refreshTokenSuppliesForBlock = tokenQueries.refreshTokenSuppliesForBlock;
    return { db, state, tick, decimals };
}

function openVmProjectionBlock(run, block){
    run.db.blockIndex = block;
    run.db._vmSnapshotMemo = new Map();
}

async function applyVmProjectionEvent(run, event, block, actionIndex){
    const { state, db, tick, decimals } = run;
    state.actions.push({ action_index: actionIndex, block_index: block });
    if(event.kind === 'issue')
        await db.createToken({ TICK: tick, SUPPLY: await db.getTokenSupply(tick) });
    const row = { action_index: actionIndex, tick_id: decimals, amount: event.amount };
    if(event.kind === 'issue' || event.kind === 'mint') state.credits.push(row);
    if(event.kind === 'send') { state.credits.push(row); state.debits.push(row); }
    if(event.kind === 'destroy') state.debits.push(row);
    if(event.kind === 'escrow') { state.debits.push(row); state.escrows.push(row); }
    if(event.kind === 'refund') {
        state.credits.push(row);
        state.escrows.push({ ...row, amount: '-' + event.amount });
    }
    state.tokenExists = true;
    const oldAnswer = String(await db.getTokenSupply(tick, block, actionIndex + 1));
    const newAnswer = String(await db.getTokenSupplyForVm(decimals, decimals, block, actionIndex + 1));
    assert.strictEqual(newAnswer, oldAnswer,
        event.kind + ' at block ' + block + ' action ' + actionIndex);
    state.answers.push(oldAnswer);
}

async function closeVmProjectionBlock(run, block){
    await run.db.refreshTokenSuppliesForBlock(block);
    run.db._vmSnapshotMemo = null;
}

async function assertVmSupplyRandomizedEquivalence(){
    for(const decimals of [0, 8, 18]){
        let run = vmProjectionHarness(decimals);
        let actionIndex = 1;
        const canonical = [];
        const apply = async (event, block) => {
            if(!(run.db._vmSnapshotMemo instanceof Map) || Number(run.db.blockIndex) !== block)
                openVmProjectionBlock(run, block);
            await applyVmProjectionEvent(run, event, block, actionIndex);
            canonical.push({ event, block, actionIndex });
            actionIndex++;
        };
        const first = randomHistory(0xa110 + decimals, decimals, 28);
        assert(first.every(item => typeof item.amount === 'string' && !/[eE]/.test(item.amount)));
        if(decimals < 18){
            for(const kind of ['issue', 'mint', 'destroy']){
                assert(first.some(item => item.kind === kind &&
                    (item.amount.split('.')[1] || '').slice(decimals).replace(/0/g, '') !== ''),
                kind + ' must exercise ledger precision finer than ' + decimals + ' decimals');
            }
        }
        for(const event of first) await apply(event, 800);
        await closeVmProjectionBlock(run, 800);

        run = vmProjectionHarness(decimals, clone(run.state));
        const second = randomHistory(0xb220 + decimals, decimals, 20).slice(1);
        for(const event of second.slice(0, 7)) await apply(event, 801);
        const undoState = clone(run.state);
        const undoCanonicalLength = canonical.length;
        const undoActionIndex = actionIndex;
        for(const event of second.slice(7, 11)) await apply(event, 801);
        run = vmProjectionHarness(decimals, undoState);
        openVmProjectionBlock(run, 801);
        canonical.length = undoCanonicalLength;
        actionIndex = undoActionIndex;
        for(const event of second.slice(11)) await apply(event, 801);
        await closeVmProjectionBlock(run, 801);

        const common = clone(run.state);
        const commonCanonicalLength = canonical.length;
        const forkActionIndex = actionIndex;
        const losing = randomHistory(0xc330 + decimals, decimals, 9).slice(1);
        for(const event of losing) await apply(event, 802);
        await closeVmProjectionBlock(run, 802);

        const orphanIds = new Set(run.state.actions.filter(row => Number(row.block_index) === 802)
            .map(row => Number(row.action_index)));
        for(const table of ['credits', 'debits', 'escrows'])
            run.state[table] = run.state[table].filter(row => !orphanIds.has(Number(row.action_index)));
        run.state.actions = run.state.actions.filter(row => Number(row.block_index) !== 802);
        run.state.answers.length = common.answers.length;
        await run.db.updateTokens([run.tick], true, 801);
        assert.strictEqual(String(run.state.tokenSupply), String(common.tokenSupply));
        canonical.length = commonCanonicalLength;
        actionIndex = forkActionIndex;

        const replacement = randomHistory(0xd440 + decimals, decimals, 11).slice(1);
        for(const event of replacement) await apply(event, 802);
        await closeVmProjectionBlock(run, 802);

        const fresh = vmProjectionHarness(decimals);
        let lastBlock = null;
        for(const item of canonical){
            if(lastBlock !== null && item.block !== lastBlock){
                await closeVmProjectionBlock(fresh, lastBlock);
                openVmProjectionBlock(fresh, item.block);
            }
            if(lastBlock === null) openVmProjectionBlock(fresh, item.block);
            await applyVmProjectionEvent(fresh, item.event, item.block, item.actionIndex);
            lastBlock = item.block;
        }
        await closeVmProjectionBlock(fresh, lastBlock);
        assert.deepStrictEqual(fresh.state, run.state,
            decimals + ' decimals restart, undo, rollback and fresh sync');
    }
}

async function vmHistoryReadCount(historyRows){
    let historicalReads = 0;
    let currentReads = 0;
    const util = new Utility({ COIN: 'BTC', NETWORK: 'regtest' });
    const db = {
        util,
        blockIndex: 900,
        _vmSnapshotMemo: new Map(),
        async doQuery(query){
            for(const table of ['credits', 'debits', 'escrows'])
                assert(query.includes(`FORCE INDEX (${table}_tick_action_amount)`));
            if(query.includes('a.block_index<?')) historicalReads++;
            else if(query.includes('a.block_index=?') && query.includes('m.action_index<?')) currentReads++;
            else assert.fail('unexpected VM supply query: ' + query);
            return [{ credits: '100.4', debits: '0.4', escrows: '0' }];
        },
    };
    const answers = [];
    let liveEpoch = 1;
    const liveRead = action => txEpochStore.run(
        { owner: db, epoch: liveEpoch, consensus: true },
        () => controllersVm.getTokenSupplyForVm.call(db, 7, 8, 900, action));
    for(let i = 0; i < 5; i++) answers.push(String(await liveRead(historyRows + 10 + i)));
    // A dry run beside the block has no live-block memo and cannot consume or replace its base.
    answers.push(String(await txEpochStore.run(
        { owner: db, epoch: 2, consensus: false },
        () => controllersVm.getTokenSupplyForVm.call(db, 7, 8, 900, historyRows + 20))));
    answers.push(String(await liveRead(historyRows + 21)));
    // A retry and a second generation at the same height each receive a fresh root map.
    liveEpoch++;
    db._vmSnapshotMemo = new Map();
    answers.push(String(await liveRead(historyRows + 22)));
    answers.push(String(await liveRead(historyRows + 23)));
    liveEpoch++;
    db._vmSnapshotMemo = new Map();
    answers.push(String(await liveRead(historyRows + 24)));
    return { historyRows, historicalReads, currentReads, answers };
}

async function assertFractionalBurnsCrossBlocks(){
    const run = vmProjectionHarness(0);
    openVmProjectionBlock(run, 799);
    await applyVmProjectionEvent(run, { kind: 'issue', amount: '100' }, 799, 1);
    await closeVmProjectionBlock(run, 799);
    openVmProjectionBlock(run, 800);
    await applyVmProjectionEvent(run, { kind: 'destroy', amount: '0.4' }, 800, 2);
    await closeVmProjectionBlock(run, 800);
    assert.strictEqual(String(run.state.tokenSupply), '100');
    openVmProjectionBlock(run, 801);
    await applyVmProjectionEvent(run, { kind: 'destroy', amount: '0.4' }, 801, 3);
    assert.strictEqual(run.state.answers[run.state.answers.length - 1], '99');
}

async function assertForwardIssueRebuildsSupply(){
    const queries = [];
    let exists = true;
    const db = {
        util: {
            isNull: value => value === null || value === undefined || value === '',
            isNumeric: value => value !== null && value !== '' && !Number.isNaN(Number(value)),
            storesInIntegerColumn: () => true,
            fitIntegerColumn: value => value,
            bcformat: value => String(value),
        },
        config: { MIN_TOKEN_DECIMALS: 0, MAX_TOKEN_DECIMALS: 18 },
        normalizeDataValues: value => value,
        async createTicker(){ return 7; },
        async createAddress(){ return 8; },
        async doQuery(query, args){
            queries.push({ query, args });
            if(query === 'SELECT id FROM tokens WHERE tick_id=? LIMIT 1')
                return exists ? [{ id: 1 }] : [];
            return { affectedRows: 1 };
        },
    };
    await tokenWriter.createToken.call(db, {
        TICK: 'ALPHA', OWNER: 'owner', ACTION_INDEX: 20, DECIMALS: 8, SUPPLY: '123.00000000',
    });
    const update = queries[1];
    assert(/^\s*supply=\?/m.test(update.query));
    assert(update.args.includes('123.00000000'));
    exists = false;
    queries.length = 0;
    await tokenWriter.createToken.call(db, {
        TICK: 'BETA', OWNER: 'owner', ACTION_INDEX: 21, DECIMALS: 8, SUPPLY: '456.00000000',
    });
    assert.strictEqual(queries[1].args[22], '456.00000000');
    const settleSource = fs.readFileSync(
        path.resolve(__dirname, '../../../../src/actions/issue/settle.js'), 'utf8');
    assert.match(settleSource, /createToken\(data\)/);
    assert.doesNotMatch(settleSource, /createToken\(data,\s*\{/);
}

function walkAst(node, visit){
    if(!node || typeof node !== 'object') return;
    visit(node);
    for(const key of Object.keys(node)){
        const value = node[key];
        if(Array.isArray(value)) value.forEach(child => walkAst(child, visit));
        else if(value && typeof value.type === 'string') walkAst(value, visit);
    }
}

function sourceFiles(root){
    let out = [];
    for(const entry of fs.readdirSync(root, { withFileTypes: true })){
        const full = path.join(root, entry.name);
        if(entry.isDirectory()) out = out.concat(sourceFiles(full));
        else if(entry.isFile() && entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) out.push(full);
    }
    return out;
}

function assertSupplyCallerAudit(){
    const sourceRoot = path.resolve(__dirname, '../../../../src');
    const allowed = new Set([
        'actions/issue/index.js',
        'actions/mint/validate.js',
        'chain/genesis/protocol_token.js',
        'consensus/ownership_escrow_gate.js',
    ]);
    const misses = [];
    for(const file of sourceFiles(sourceRoot)){
        const relative = path.relative(sourceRoot, file);
        const ast = acorn.parse(fs.readFileSync(file, 'utf8'), {
            ecmaVersion: 'latest', sourceType: 'script', locations: true,
        });
        walkAst(ast, node => {
            if(node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return;
            const property = node.callee.computed ? node.callee.property.value : node.callee.property.name;
            if(property !== 'getTokenInfo' || allowed.has(relative)) return;
            const option = node.arguments[3];
            const optedOut = option && option.type === 'ObjectExpression' && option.properties.some(prop =>
                (prop.key.name === 'supply' || prop.key.value === 'supply') &&
                prop.value.type === 'Literal' && prop.value.value === false);
            if(!optedOut && !(relative === 'db/database/ledger_checks.js' && node.loc.start.line > 160))
                misses.push(relative + ':' + node.loc.start.line);
        });
    }
    assert.deepStrictEqual(misses, []);
}

async function assertStateHashEquivalence(){
    const blk = { blockToParse: 501, blockTime: 1000, rawBlockTime: 999 };
    const perAction = stateHashBlockHarness();
    await perAction.db.updateTokens(['ALPHA'], true);
    await blockPasses.finalizeBlock.call(perAction.indexer, blk, false);
    const deferred = stateHashBlockHarness();
    await deferred.db.updateTokens(['ALPHA']);
    await blockPasses.finalizeBlock.call(deferred.indexer, blk, false);
    assert.strictEqual(perAction.preimages.length, 1);
    assert.strictEqual(deferred.preimages.length, 1);
    assert.deepStrictEqual(
        perAction.preimages[0].token_supply, [{ tick: 'ALPHA', supply: '13.00' }]
    );
    assert.deepStrictEqual(
        deferred.preimages[0].token_supply, [{ tick: 'ALPHA', supply: '13.00' }]
    );
    assert.strictEqual(JSON.stringify(deferred.preimages[0]), JSON.stringify(perAction.preimages[0]));
    assert.deepStrictEqual(perAction.statsRefreshes, [501]);
    assert.deepStrictEqual(deferred.statsRefreshes, [501]);
    await assertRandomHistoryEquivalence();
}

async function assertRefreshOrder(){
    const { calls, updates, indexer } = refreshOrderHarness();
    const result = await blockPasses.finalizeBlock.call(indexer, {
        blockToParse: 501,
        blockTime: 1000,
        rawBlockTime: 999,
    }, false);
    assert.deepStrictEqual(result, ['ledger', 'actions', 'contracts']);
    assert.deepStrictEqual(calls, [
        'refresh:touched',
        'refresh:credits',
        'refresh:debits',
        'refresh:escrows',
        'refresh:update',
        'block',
        'markets',
        'sanity:501',
        'stats:501',
    ]);
    assert.deepStrictEqual(updates, [['13.00', 7]]);
}

async function assertOrdinaryUpdateDoesNotRebuild(){
    const { db, calls } = tokenHarness();
    await db.updateTokens(['ALPHA']);
    assert.deepStrictEqual(calls.filter(call => call.startsWith('getTokenInfo:')), []);
    assert.deepStrictEqual(calls.filter(call => call.startsWith('createToken:')), []);
    assert.strictEqual(calls.filter(call => /\bSUM\s*\(/i.test(call)).length, 0);
    const reads = await Promise.all([sendHistoryReadCount(1000), sendHistoryReadCount(100000)]);
    assert.deepStrictEqual(reads, [
        { historyRows: 1000, supplyReads: 0, supplyRowsRead: 0 },
        { historyRows: 100000, supplyReads: 0, supplyRowsRead: 0 },
    ]);
}

async function assertRollbackUpdateRebuilds(){
    const { db, calls } = tokenHarness();
    await db.updateTokens(['ALPHA'], true);
    assert.strictEqual(calls.filter(call => call === 'getTokenInfo:ALPHA').length, 1);
    assert.strictEqual(calls.filter(call => call === 'createToken:ALPHA').length, 1);
}

describe('block-scoped token supply refresh @unit @regression @tier1', function () {
    it('hashes the same token_supply state as the per-action rebuild when an action defers supply',
        assertStateHashEquivalence);
    it('runs once before the blocks row is hashed and before the sanity check', assertRefreshOrder);
    it('does not reconstruct full supply during ordinary forward updates',
        assertOrdinaryUpdateDoesNotRebuild);
    it('rebuilds token information immediately during rollback updates', assertRollbackUpdateRebuilds);
    it('matches full-history supply through issue, mint, destroy, escrow, undo, restart and rollback',
        assertVmSupplyRandomizedEquivalence);
    it('rounds two cross-block 0.4 burns on a 0-decimal supply to 99',
        assertFractionalBurnsCrossBlocks);
    it('reads prior history once per live token and isolates dry runs, retries and generations', async function () {
        const answers = Array(10).fill('200');
        assert.deepStrictEqual(await vmHistoryReadCount(1000),
            { historyRows: 1000, historicalReads: 4, currentReads: 10, answers });
        assert.deepStrictEqual(await vmHistoryReadCount(100000),
            { historyRows: 100000, historicalReads: 4, currentReads: 10, answers });
    });
    it('restores the full ISSUE supply rebuild in settle and token_writer',
        assertForwardIssueRebuildsSupply);
    it('opts every audited non-supply token-info caller out of ledger aggregation',
        assertSupplyCallerAudit);
});
