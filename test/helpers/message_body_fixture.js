/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC, https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available; contact
 * legal@dankest.llc.
 *
 **********************************************************************
 *
 * One value of every JSON type for a message body field, and a node that runs whole
 * blocks through the real block loop, dispatcher and handlers over a mock database.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const sinon  = require('sinon');
const zlib   = require('zlib');

const { createMockIndexer, createTokenInfo } = require('../fixtures/mocks');
const abw   = require('../../src/actions/attest/attest_batch_wire.js');
const hubPushes = require('../../src/db/hub_pushes/index.js');
const Attest = require('../../src/actions/attest/index.js');
const Bet    = require('../../src/actions/bet/index.js');
const Vote   = require('../../src/actions/vote/index.js');
const Xcall  = require('../../src/actions/xcall/index.js');
const blockParse  = require('../../src/XChainIndexer/block_parse.js');
const blockPasses = require('../../src/XChainIndexer/block_passes.js');
const blockCommit = require('../../src/XChainIndexer/block_commit.js');
const blockFaults = require('../../src/XChainIndexer/block_faults.js');
const dispatchMethods    = require('../../src/actions/actions_class/dispatch.js');
const transactionMethods = require('../../src/actions/actions_class/transaction.js');
const { chunkStore } = require('./attest_batch_rail_fixture.js');
const { PUBKEY_A }   = require('./attest_fixture.js');

// The value types a JSON body can hold, each as [name, value]. The last four objects name one
// of the two conversion methods as an ordinary key, alone or inside a list.
const JSON_TYPES = [
    ['string', 'text'], ['empty string', ''], ['number', 7], ['negative number', -1.5],
    ['true', true], ['false', false], ['null', null],
    ['empty list', []], ['list', ['text', 7]], ['list of lists', [[], [null, 'text']]],
    ['empty object', {}], ['object', { a: 1 }], ['object in a list', [{ a: 1 }]],
    ['object with a valueOf key', { valueOf: 1 }],
    ['object with a toString key', { toString: 1 }],
    ['object with both keys', { toString: 'x', valueOf: null }],
    ['object with a toString key in a list', [{ toString: null }]],
];

// A copy of `body` with the value at `path` replaced, or removed when `value` is undefined.
function withValue(body, path, value) {
    const copy = JSON.parse(JSON.stringify(body));
    const last = path[path.length - 1];
    const at = path.slice(0, -1).reduce((node, key) => node[key], copy);
    if (value === undefined) delete at[last];
    else at[last] = value;
    return copy;
}

// The wires carrying `body` under the header `win` declares: a head, plus continuations
// when `chunks` is more than one.
function batchWires(win, body, chunks = 1) {
    return bodyWires(win, JSON.stringify(body), chunks);
}

// The same for a body given as its JSON text.
function bodyWires(win, text, chunks = 1) {
    const bytes = Buffer.from(text, 'utf8');
    const b64   = zlib.deflateRawSync(bytes).toString('base64');
    const key   = abw.computeBatchKey(win);
    const crc   = abw.crc32Hex(bytes);
    const size  = Math.ceil(b64.length / chunks);
    const wires = ['ATTEST|5|' + [key, win.network, win.window_start, win.window_end, win.row_count,
                                  win.btc_block_height, crc, chunks, b64.slice(0, size)].join('|')];
    for (let i = 1; i < chunks; i++)
        wires.push('ATTEST|6|' + [key, i, chunks, crc, b64.slice(i * size, (i + 1) * size)].join('|'));
    return wires;
}

const NOT_READ = 'block not committed';

function stubDatabase(db) {
    let nextAction = 0;
    db.createTxIndex     = sinon.stub().resolves(1);
    db.createActionIndex = sinon.stub().callsFake(async () => ++nextAction);
    db.getTokenInfo.resolves(createTokenInfo({ TICK: 'TEST', TICK_ID: 2, DECIMALS: 8 }));
    db.getAddressBalances.resolves({ 1: '1000', 2: '1000' });
    db.getValidatorsByCapability   = sinon.stub().resolves([{ pubkey: PUBKEY_A }]);
    db.getStakeWeightsByCapability = sinon.stub().resolves([{ pubkey: PUBKEY_A, source: 'SA', weight: '100' }]);
    db.getActiveCapabilityCount    = sinon.stub().resolves(1);
    for (const name of ['createSavepoint', 'releaseSavepoint', 'rollbackToSavepoint']) db[name] = sinon.stub().resolves(name);
    db.getPushGeneration = sinon.stub().resolves(0);
    // Use the real outbox writer so payloads are written here as in production.
    db.queuedPushes = [];
    const outbox = { transactionConnection: {}, doQuery: async (sql, args) => { db.queuedPushes.push(args[2]); return { insertId: 1 }; } };
    db.enqueueHubPushTx = hubPushes.enqueueHubPushTx.bind(outbox);
    db.stageHubPush      = sinon.stub();
}

function chainActions(ix) {
    const actions = Object.assign({}, dispatchMethods, transactionMethods, {
        config: ix.config, util: ix.util, mapper: ix.mapper,
        decoderDb: ix.decoderDb, indexerDb: ix.indexerDb,
        protocolChanges: ix.protocolChanges, hubClient: { enabled: true },
        actionAliases: {}, _actionCounters: {},
        assignActionAddressIds: sinon.stub().resolves(),
        actionExecute: { parse: sinon.stub().resolves() },
    });
    actions.actionAttest = new Attest(actions);
    actions.actionBet    = new Bet(actions);
    actions.actionVote   = new Vote(actions);
    actions.actionXcall  = new Xcall(actions);
    return actions;
}

/**
 * A node on one chain. `runBlock(wires, closing)` runs one block through processBlock and
 * resolves to { committed, statuses }: whether the block was committed, and the status each
 * wire's action ended with. `closing` stands in for the passes after the transactions.
 */
function chainNode(coin, options = {}) {
    const ix = createMockIndexer();
    Object.assign(ix.config, {
        COIN: coin, CHAIN: coin, NETWORK: options.network || 'regtest', BLOCK_CHECK_INTERVAL: 1,
    });
    ix.config['GAS_SCHEDULE'] = Object.assign({}, ix.config['GAS_SCHEDULE'], { VM_XCALL_CALLBACK: 100000 });
    stubDatabase(ix.indexerDb);
    sinon.stub(ix.util, 'processTransactionLedgerChanges').resolves();
    sinon.stub(ix.util, 'logError');
    const rows    = chunkStore(ix.indexerDb);
    const actions = chainActions(ix);
    let height = options.height == null ? 6300000 : options.height;
    const node = Object.assign({}, blockParse, blockPasses, blockFaults, {
        config: ix.config, util: ix.util, indexerDb: ix.indexerDb, actions, batchRows: rows,
        abandonBlock:         blockCommit.abandonBlock,
        openBlockTransaction: async () => false,
        blockWatchdogTimeout: () => 5000,
        afterBlockCommit:     async (blk, counts, last) => last + 1,
        runOpeningPasses:     async ({ blockTransactions, statuses }) => {
            for (const tx of blockTransactions) statuses.push((await actions.processTransaction(tx))['STATUS']);
        },
        runSettlementPasses: async () => {}, runCrossChainPasses: async () => {}, runRewardPasses: async () => {},
        runClosingPasses:    async (blk) => { if (blk.closing) await blk.closing(blk); },
        finalizeBlock:       async () => [0, 0, 0],
    });
    node.runBlock = async (wires, closing, source = 'SourceA') => {
        const block = ++height;
        const statuses = [];
        const blockTransactions = wires.map((data) => ({
            data, source, destination: null, block_index: block, block_time: 1700000000, tx_hash: 'a'.repeat(64), tx_vout: 0,
        }));
        const out = await node.processBlock({ blockToParse: block, blockTransactions, statuses, closing }, block - 1, block - 1);
        return { committed: out.committed, statuses };
    };
    return node;
}

// Run one message's wires a block each, then an untouched message, and return the verdict.
// The verdict of a batch is its head's, which the last continuation can still change. Each
// message starts with no stored batch, so one node can serve a whole table.
async function verdictOf(node, wires, untouched) {
    node.batchRows.length = 0;
    let status;
    for (const wire of wires) {
        const block = await node.runBlock([wire]);
        if (!block.committed) return NOT_READ;
        if (status === undefined) status = block.statuses[0];
    }
    const next = await node.runBlock([untouched], null, 'SourceB');
    assert.strictEqual(next.committed, true, 'the next block follows');
    if (node.batchRows.length > 0) status = node.batchRows[0].status;
    return String(status);
}

function quiet() {
    for (const level of ['info', 'warn', 'error', 'log']) sinon.stub(console, level);
}

// Return the callback arguments after the fixed ones, or NOT_READ when the block does not commit.
async function delivered(node, closing) {
    const block = await node.runBlock([], closing);
    if (!block.committed) return NOT_READ;
    assert.strictEqual((await node.runBlock([])).committed, true, 'the next block follows');
    const run = node.actions.actionExecute.parse;
    return run.called ? run.firstCall.args[0].slice(-2) : 'no callback';
}

// A binding poll that closes in the block being run, through the real finalization sweep.
function pollCloses(node, params, delayed) {
    const poll = { action_index: 77, poll_status: 'open', end_block: 1, callback_contract_index: 5,
                   callback_method: 'onPoll', callback_on: 'always', callback_params: params,
                   finalized_action_index: 78, tick_id: null };
    const db = node.indexerDb;
    const none = async () => [];
    Object.assign(db, {
        getDuePolls: delayed ? none : async () => [poll], getArmedPolls: none,
        getPollTallyInputWatermarks: async () => new Map(),
        getDueCallbackPolls: delayed ? async () => [poll] : none,
        clearPollTallyWatermarkEntry: () => {}, getPoll: async () => poll, setPollCallbackIndex: async () => {},
        finalizePoll: async () => ({ poll_status: 'finalized', winning_option: '0' }),
    });
    sinon.stub(node.actions.actionVote, 'settleDeposit').resolves();
    return (blk) => node.util.processVoteFinalizations(node.actions, db, blk.blockToParse, 1700000000);
}

module.exports = {
    NOT_READ, JSON_TYPES, withValue, batchWires, bodyWires, chainNode, verdictOf, delivered, pollCloses, quiet
};
