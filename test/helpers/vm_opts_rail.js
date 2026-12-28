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
 * Runs the three host paths that hand options to the contract VM (EXECUTE, controller
 * guard, DEPLOY constructor) over the real snapshot loaders and typical driver rows.
 *
 ********************************************************************/

'use strict';

const sinon = require('sinon');
const { bignumber } = require('mathjs');

const Database = require('../../src/db');
const Batch    = require('../../src/actions/batch/index.js');
const Deploy   = require('../../src/actions/deploy/index.js');
const Execute  = require('../../src/actions/execute/index.js');
const { executeConstructor } = require('../../src/actions/deploy/constructor_run.js');
const { buildInjectedExecContext, SYNTH_TAGS } = require('../../src/consensus/exec_context.js');
const { SOURCE, CONTRACT, buildExecute, executeData } = require('../unit/actions/execute.test/helpers/fixture.js');

const PUBKEYS = ['11'.repeat(32), '22'.repeat(32)];
const SYMBOLS = { 1: 'TEST', 2: '__proto__', 3: 'constructor' };

const LOADERS = ['buildVmBalancesAndTokenInfo', 'getContractStakeDataForVM', 'getContractStakeRowCountForVM',
    'getOracleDataForVM', 'getCrossChainDataForVM', 'reuseCrossChainSnapshot', 'buildCrossChainDataForVM',
    'getPollResultsForVM', 'reusePollSnapshot', 'buildPollResultsForVM', 'getAttestationDataForVM',
    'getTransactionPaymentsForVM', 'getContractState', 'assertPriceBarrierNotSkipped'];

// One contract for every path: it returns all it can read about the holder's tokens and the stakes.
const READER_CODE = `
function read(){
    var out = { tokens: {}, stakes: {} };
    function attempt(fn){ try { return fn(); } catch(e){ return 'threw ' + e.message; } }
    ['TEST', '__proto__', 'constructor', 'NONE'].forEach(function(tick){
        out.tokens['t:' + tick] = [attempt(function(){ return xchain.getTokenInfo(tick); }),
            attempt(function(){ return xchain.getBalance(xchain.getSourceAddress(), tick); })];
        out.stakes['t:' + tick] = [attempt(function(){ return xchain.contract.getTotalStaked(tick); }),
            attempt(function(){ return xchain.contract.getStakers(tick); })];
    });
    xchain.state.set('seen', JSON.stringify(out).length);
    return out;
}
module.exports = { meta: { name: 'Reader', description: 'Returns what it can read.', version: '1.0.0' },
    initialize: read, guard: read, transfer: read };`;

// Token metadata as getTokenInfo returns it: every field set, only the required ones, and
// fields that are null or undefined.
function tokenInfos(){
    return {
        TEST: { ACTION_INDEX: 4, TICK: 'TEST', TICK_ID: 1, OWNER: SOURCE, MAX_SUPPLY: '1000', MAX_MINT: '10',
            DECIMALS: 8, DESCRIPTION: 'caf\u00e9 \u2028 \ud83d\ude00', LOCK_MAX_SUPPLY: 1, LOCK_MINT_SUPPLY: 0,
            LOCK_MINT: 0, LOCK_MAX_MINT: 1, LOCK_DESCRIPTION: 0, LOCK_SLEEP: 0, LOCK_CALLBACK: 0,
            CALLBACK_TICK: 'OTHER', CALLBACK_BLOCK: 900, CALLBACK_AMOUNT: '0.5', ALLOW_LIST: 12, BLOCK_LIST: 13,
            BRIDGE_CHAINS: 'LTC,DOGE', MIN_DEPTH: 6, LOCK_BRIDGE: 0, MINT_ADDRESS_MAX: '5',
            MINT_START_BLOCK: 1, MINT_STOP_BLOCK: 9, BRIDGED: 1, SUPPLY: bignumber('5.5') },
        ['__proto__']: { ACTION_INDEX: 5, TICK: '__proto__', TICK_ID: 2, DECIMALS: 18, BRIDGED: 0,
            SUPPLY: bignumber('0.000000000000000003') },
        constructor: { ACTION_INDEX: 6, TICK: 'constructor', TICK_ID: 3, DECIMALS: 0, DESCRIPTION: undefined,
            ALLOW_LIST: null, BLOCK_LIST: undefined, BRIDGED: 0, SUPPLY: bignumber('123456789012345678901234567890') },
    };
}

function stakeRows(){
    return Object.entries(SYMBOLS).flatMap(([id, tick]) => PUBKEYS.map((pubkey, i) => ({
        action_index: 20 + i, signing_pubkey_id: i + 1, pubkey, tick_id: Number(id), tick,
        amount: (i + 1) + '.25', activation_block: 1, deactivation_block: null })));
}

// First matching statement wins, so the narrower patterns come first.
const ROWS = [
    [/COUNT\(\*\) AS row_count/, () => [{ row_count: 2 }]],
    [/FROM contract_stakes/, stakeRows],
    [/FROM contract_state/, () => [{ state_key: 'n', state_value: '5' },
        { state_key: '__proto__', state_value: '{"a":[1,null]}' }, { state_key: 'raw', state_value: 'not json' }]],
    [/latest_block/, () => [{ latest_block: 90 }]],
    [/DISTINCT round_number/, () => [{ round_number: 7 }]],
    [/FROM price_snapshots/, () => [{ coin_pair: 'BTC-USD', price: '60000.12', round_number: 7, block_timestamp: 1699999990 }]],
    [/FROM poll_results/, () => [{ poll_index: 30, option_index: 0, total_weight: '9.5', voter_count: 2 }]],
    [/FROM polls p/, () => [{ action_index: 30, poll_status: 'finalized', winning_option: 0, total_weight: '9.5',
        total_voters: 2, decided_early: 1, tick: 'TEST' }]],
    [/FROM cross_chain_settlements/, () => [{ a_chain: 'BTC', a_action_index: 1, b_chain: 'LTC', b_action_index: 2 }]],
    [/FROM xcalls/, () => [{ call_id: 'ab', result_status: 'ok', result_payload: '{"r":1}' }]],
    [/FROM attests/, () => [{ request_id: 'AB', provider_id: 'p', response_payload: 'x', response_status: 'ok',
        validator_signatures: '["s"]', block_index: 50, action_index: 51 }]],
    [/INNER JOIN deposits/, () => [{ tick: 'TEST', amount: '1.5' }, { tick: '__proto__', amount: '2' }]],
];

async function answerQuery(sql){
    const hit = ROWS.find(([pattern]) => pattern.test(sql));
    return hit ? hit[1]() : [];
}

/**
 * Wire the three paths to one VM.
 * @param {object} o
 * @param {object} o.vm            receives execute(opts)
 * @param {string} [o.network]     NETWORK the handlers run under
 * @param {string} [o.coin]        COIN and CHAIN the handlers run under
 * @param {number} [o.blockIndex]  the host block
 * @param {*} [o.contractIndex]    positional EXECUTE index, as supplied by its caller
 * @param {string[]} [o.off]       protocol changes that are not enabled
 * @returns {object} { execute, guard, deploy }, each running its path once
 */
function buildVmRail({ vm, network = 'regtest', coin = 'BTC', blockIndex = 100,
    contractIndex = String(CONTRACT), off = [] }){
    const { indexer, actionsCtx } = buildExecute();
    const config = Object.assign({}, actionsCtx.config, { NETWORK: network, COIN: coin, CHAIN: coin });
    const db = indexer.indexerDb;
    db.config = config;
    db.util = indexer.util;
    for(const name of LOADERS) db[name] = Database.prototype[name].bind(db);
    db.doQuery = sinon.stub().callsFake(answerQuery);
    db.doQueryStrict = db.doQuery;
    db.getContract = sinon.stub().resolves({ contract_index: CONTRACT, code: READER_CODE, status_id: 1 });
    db.getFeeRecord = sinon.stub().resolves({ amount: '0' });
    db.getStatusId = sinon.stub().resolves(1);
    db.getTicker = sinon.stub().callsFake(async (id) => SYMBOLS[id]);
    db.getTokenDecimalPrecision = sinon.stub().resolves(18);
    db.getAddressBalances = sinon.stub().callsFake(async () => ({ 1: bignumber('7.25'), 2: bignumber('8'), 3: bignumber('9') }));
    db.getTokenInfo = sinon.stub().callsFake(async (symbol) => Object.entries(tokenInfos()).find(([k]) => k === symbol)?.[1] || false);
    Object.assign(actionsCtx, { config, vm, hubDb: null,
        protocolChanges: { isDefined: () => true, isEnabled: async (name) => !off.includes(name) } });
    actionsCtx.actionAliases = {};
    actionsCtx.isBatchProbeForbiddenSubAction = (action) => action === 'EXECUTE';
    actionsCtx.processAction = async (action, params, runData, error) => {
        if(action !== 'EXECUTE') throw new Error('unexpected VM rail BATCH action ' + action);
        return new Execute(actionsCtx).parse(params, runData, error);
    };

    const data = () => executeData({ BLOCK_INDEX: blockIndex, BLOCK_TIME: 1700000000,
        ACTION_INDEX: 60, TX_VOUT: 0, TX_HASH: 'aa'.repeat(32) });
    const injected = (synthTag, synthId, callback, extra = {}) => buildInjectedExecContext({
        chain: coin, network, contractIndex: CONTRACT, actionIndex: 60,
        blockIndex, blockTime: 1700000000, emitter: 59, synthTag, synthId,
        callback, extra,
    });
    const runExecute = async (runData) => {
        await new Execute(actionsCtx).parse(['0', contractIndex, 'transfer', 'x', ''], runData, null);
        return runData;
    };
    return {
        db,
        execute: () => runExecute(data()),
        emittedExecute: () => runExecute(Object.assign(data(), { IS_EMISSION: true,
            EMITTER: CONTRACT, CALL_DEPTH: 1, CALL_PATH: '0', ROOT_ACTION_INDEX: 0,
            VM_GAS_LIMIT: 1000000 })),
        attestCallback: () => runExecute(injected(SYNTH_TAGS.ATTEST_MIRROR_RESPONSE, 'request', true)),
        voteCallback: () => runExecute(injected(SYNTH_TAGS.VOTE_CALLBACK, 'vote', true)),
        xcallCallback: () => runExecute(injected(SYNTH_TAGS.XCALL_CALLBACK, 'call', true,
            { CALL_DEPTH: 0, VM_GAS_LIMIT: 1000000, CROSS_HOPS: 1 })),
        xexecTarget: () => runExecute(injected(SYNTH_TAGS.XCALL_EXEC, 'call', false,
            { CALL_DEPTH: 0, VM_GAS_LIMIT: 1000000, CROSS_HOPS: 1, IS_CROSS_CALL: true })),
        batchExactQuote: async () => {
            const runData = Object.assign(data(), {
                ACTION: 'BATCH', FORMAT: 0,
                TX_DATA: 'BATCH|0|EXECUTE|0|' + contractIndex + '|transfer|x|',
                FEE_PROBE: true, GUARD_INERT: true, DRY_RUN: true,
                BATCH_FEE_QUOTE: true, BATCH_FEE_QUOTE_EXACT: true,
            });
            await new Batch(actionsCtx).parse(['0'], runData, null);
            return runData;
        },
        guard:   () => new Execute(actionsCtx).runControllerGuard({ actionType: 'SEND', controllerIndex: CONTRACT,
            tick: 'TEST', from: SOURCE, to: SOURCE, amount: '1', price: '', proceedsTick: '', hostData: data(), callDepth: 0, seq: 0 }),
        deploy:  () => executeConstructor(new Deploy(actionsCtx), { data: data(), code: READER_CODE, runConstructor: true,
            contractAddress: 'C:BTC:60', constructorParams: 'a|b', rootDiscrim: 0, totalGas: 0 }),
    };
}

/** A VM double that records the options of every run and ends it at once. */
function recordingVm(){
    const seen = [];
    return { seen, execute: async (opts) => {
        seen.push(opts);
        return { success: true, error: null, gasUsed: 1, returnValue: null, stateChanges: [], stateDeletes: [], emittedActions: [], logs: [] };
    } };
}

module.exports = {
    PATHS: ['execute', 'guard', 'deploy'],
    ORACLE_PATHS: ['execute', 'emittedExecute', 'attestCallback', 'voteCallback',
        'xcallCallback', 'xexecTarget', 'guard', 'deploy'],
    SYMBOLS, tokenInfos, buildVmRail, recordingVm,
};
