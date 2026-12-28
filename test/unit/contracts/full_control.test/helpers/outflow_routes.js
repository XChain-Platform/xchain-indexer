// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// Every action by which an account gives up tokens, escrow, supply control or a
// deed, each as one valid wire over its real handler. A route names:
//   runs     - the guard runs the account controller must see, [actionType, actionClass] in order
//   gasReads - how many times the handler reads the GAS token row below the gate
//   payer    - the account charged when it is not SOURCE
//   sweepsGas - the route moves the whole GAS balance, so guard gas shows in what arrives

'use strict';

process.env.INDEXER_COIN    = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const sinon = require('sinon');

const { createBaseData, createMockIndexer, createTokenInfo } = require('../../../../fixtures/mocks');
const { stubActiveAt } = require('../../../../helpers/gate_modules.js');
const { KEY_PROOF_GATE } = require('../../../../../src/consensus/key_proof/index.js');
const Bet   = require('../../../../../src/actions/bet/index.js');
const Stake = require('../../../../../src/actions/stake/index.js');
const Swap  = require('../../../../../src/actions/swap/index.js');
const { freshAirdrop } = require('../../../actions/token/airdrop.test/helpers/airdrop_fixtures.js');
const { freshDestroySuite } = require('../../../actions/token/destroy.test/helpers/destroy_suite.js');
const { createDividendHarness } = require('../../../actions/token/dividend.test/helpers/dividend_harness.js');
const { makeSweepContext } = require('../../../actions/token/sweep.test/helpers/sweep_context.js');
const { makeMintContext } = require('../../../actions/token/mint.test/helpers/mint_context.js');
const { buildIssue, makeFormat0Params } = require('../../../actions/token/issue.test/helpers/fixture.js');
const { freshCallback, makeTokenInfo, makeCallbackTokenInfo } = require('../../../actions/contract/callback.test/helpers/callback_fixtures.js');
const { makeOrderContext } = require('../../../actions/market/order.test/helpers/order_context.js');
const { createDispenserHarness } = require('../../../actions/market/dispenser.test/helpers/dispenser_harness.js');
const { feedInfo } = require('../../../actions/bridge/bet.test/helpers/bet_fixtures.js');
const xbridge = require('../../../actions/bridge/xbridge.test/helpers/xbridge_context.js');
const { freshVote } = require('../../../actions/stake/vote_invariants.test/helpers/vote_fixtures.js');
const { setUpAttestHandler, v0FeeData, v0FeeParams, FEE_PAYER } = require('../../../../helpers/attest_fixture.js');

const SOURCE     = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH';
const DEST       = 'mjrCrhL4qjKo1oGYJb78Lp8GoBiF6yFTZM';
const HOLDER     = 'mmqFL1hiu2RDuyS69KS9ko6uaMryhANwsz';
const PUBKEY     = 'a'.repeat(64);
const BLOCK_TIME = 1700000000;
const EXPIRATION = BLOCK_TIME + 86400 * 30;
const GAS_ID     = 99;

const TOKENS = {
    XCHAIN: createTokenInfo({ TICK: 'XCHAIN', TICK_ID: GAS_ID, DECIMALS: 8 }),
    TEST:   createTokenInfo({ TICK: 'TEST', TICK_ID: 1, DECIMALS: 0, OWNER: SOURCE }),
    OTHER:  createTokenInfo({ TICK: 'OTHER', TICK_ID: 2, DECIMALS: 0 }),
    'BTC.FUFU': createTokenInfo({ TICK: 'BTC.FUFU', TICK_ID: 7, DECIMALS: 2, OWNER: xbridge.BRIDGE_BTC })
};

// One ledger view for every route: SOURCE holds each token and enough GAS for any fee.
function wireLedger(db, tokens = TOKENS){
    let byId = Object.values(tokens);
    let find = (ref) => tokens[ref] || byId.find(token => String(token.TICK_ID) === String(ref)) || null;
    db.getTokenInfo = sinon.stub().callsFake(async ref => { let t = find(ref); return t ? Object.assign({}, t) : null; });
    db.getTickerId  = sinon.stub().callsFake(async ref => { let t = find(ref); return t ? t.TICK_ID : null; });
    db.getTicker    = sinon.stub().callsFake(async id => { let t = find(id); return t ? t.TICK : null; });
    db.getAddressBalances = sinon.stub().callsFake(async () => ({ 1: '1000', 2: '1000', 7: '1000', [GAS_ID]: '1000' }));
}

function context(built, action, format, params, extra = {}){
    let { indexer, actionsCtx, handler } = built;
    wireLedger(indexer.indexerDb, built.tokens);
    let data = built.data || createBaseData(Object.assign({
        ACTION: action, FORMAT: format, SOURCE, BLOCK_INDEX: 100, BLOCK_TIME
    }, extra));
    return { handler, actions: actionsCtx, db: indexer.indexerDb, util: indexer.util, data, params };
}

function fromClass(Handler){
    let indexer = createMockIndexer();
    let actionsCtx = {
        config: indexer.config, util: indexer.util, mapper: indexer.mapper,
        decoderDb: indexer.decoderDb, indexerDb: indexer.indexerDb,
        protocolChanges: { isDefined: sinon.stub().returns(true), isEnabled: sinon.stub().resolves(true) },
        processAction: sinon.stub().resolves()
    };
    indexer.util.resetLists();
    return { indexer, actionsCtx, handler: new Handler(actionsCtx) };
}

function buildAirdrop(){
    let built = freshAirdrop();
    built.indexer.indexerDb.getListType.resolves(2);
    built.indexer.indexerDb.getList.resolves([HOLDER]);
    return context(built, 'AIRDROP', 0, ['0', 'TEST', '10', '1', null]);
}

function buildDividend(){
    let built = createDividendHarness();
    built.indexer.indexerDb.getHolders.resolves({ [HOLDER]: '10' });
    return context(built, 'DIVIDEND', 0, ['0', 'TEST', 'OTHER', '1', 'memo']);
}

function buildSweep(flags, setup){
    let built = makeSweepContext();
    built.indexer.indexerDb.getAddressOwnerships.resolves([]);
    if(setup) setup(built.indexer.indexerDb);
    let ctx = context(built, 'SWEEP', 0, ['0', DEST, ...flags]);
    // The base fee leaves only the TEST and GAS balances to move.
    ctx.db.getAddressBalances = sinon.stub().callsFake(async () => ({ 1: '1000', [GAS_ID]: '1000' }));
    return ctx;
}

// SWEEP moves an open offer's remainder to DESTINATION, whichever market holds it.
function marketEscrow(type, getter){
    let selected = ['order', 'swap', 'dispenser'].map(market => market === type ? '1' : '0');
    return buildSweep(['0', '0', ...selected], db => {
        db.getAddressEscrows.resolves([{ type, action_index: 10 }]);
        db[getter].resolves({
            ACTION_INDEX: 10, SOURCE, GIVE_TICK: 'TEST', GIVE_REMAINING: '50', GIVE_AMOUNT: '50',
            GET_ADDRESS: SOURCE, EXPIRATION, BLOCK_TIME
        });
    });
}

function buildDestroy(){
    return context(freshDestroySuite(), 'DESTROY', 0, ['0', 'TEST', '10', 'memo']);
}

function buildMint(destination){
    let built = makeMintContext();
    built.tokens = Object.assign({}, TOKENS, { TEST: createTokenInfo({
        TICK: 'TEST', TICK_ID: 1, DECIMALS: 0, SUPPLY: '0', BLOCK_INDEX: 50
    }) });
    return context(built, 'MINT', 0, ['0', 'TEST', '50', destination, '']);
}

function buildIssueMove(overrides){
    let built = buildIssue();
    built.indexer.indexerDb.getTokenSupply.resolves('500');
    return context(built, 'ISSUE', 0, makeFormat0Params(Object.assign({ TICK: 'TEST', MAX_SUPPLY: '' }, overrides)));
}

function buildCallback(){
    let built = freshCallback();
    built.tokens = { XCHAIN: TOKENS.XCHAIN, TEST: makeTokenInfo(), CBTEST: makeCallbackTokenInfo() };
    built.indexer.indexerDb.getHolders.resolves({ [HOLDER]: '10' });
    return context(built, 'CALLBACK', 0, ['0', 'TEST', null]);
}

function buildStake(format, params){
    let built = fromClass(Stake);
    let db = built.indexer.indexerDb;
    stubActiveAt(sinon, KEY_PROOF_GATE, false);
    db.createStake = sinon.stub().resolves();
    db.createContractStake = sinon.stub().resolves();
    db.getDelegationByPubkey = sinon.stub().resolves(null);
    db.getContractStakeOwner = sinon.stub().resolves(null);
    db.getPubkeyId = sinon.stub().resolves(null);
    db.isSigningPubkeyUsedByContractDelegation = sinon.stub().resolves(false);
    db.getStatusString = sinon.stub().resolves('valid');
    db.getContract = sinon.stub().resolves({ source_id: 42, status_id: 1, cooldown_blocks: 100 });
    db.getActiveStakeByPubkey = sinon.stub().resolves(format === 2 ? { source_id: 1, amount: '500', capabilities: 1 } : null);
    db.getAddressId.resolves(1);
    return context(built, 'STAKE', format, params);
}

function buildBet(){
    let built = fromClass(Bet);
    built.indexer.indexerDb.getBetFeedInfo.resolves(feedInfo());
    return context(built, 'BET', 2, ['2', '5', '0', '6', ''], { SOURCE: DEST });
}

function buildVote(deposit){
    let built = freshVote();
    let db = built.indexer.indexerDb;
    db.createPoll = sinon.stub().resolves();
    return context(built, 'VOTE', 0, ['0', 'TEST', '200', 'yes,no', '', '', '', '', '', '', '', '', deposit,
        '', '', '', '', '']);
}

function buildBridge(coin, format, params){
    let made = xbridge.makeHandler({ coin, noFeeDestination: coin !== 'BTC' });
    let built = {
        handler: made.handler, actionsCtx: made.handler.actions, data: xbridge.makeData(format, coin),
        indexer: { indexerDb: made.indexerDb, util: made.util }
    };
    built.tokens = Object.assign({}, TOKENS, { TEST: createTokenInfo({
        TICK: 'TEST', TICK_ID: 1, DECIMALS: 0, BRIDGE_CHAINS: 'DOGE'
    }) });
    return context(built, 'XBRIDGE', format, params);
}

function buildOrder(){
    let built = makeOrderContext();
    built.handler = built.order;
    return context(built, 'ORDER', 0,
        `0|BTC|TEST|1||BTC|OTHER|1||${SOURCE}|${EXPIRATION}|||`.split('|'));
}

function buildSwap(){
    return context(fromClass(Swap), 'SWAP', 0,
        ['0', 'BTC', 'TEST', '1', '', 'BTC', 'OTHER', '1', '', SOURCE, String(EXPIRATION), '', '', '']);
}

function buildDispenser(format, params){
    let built = createDispenserHarness();
    built.handler = built.dispenser;
    built.indexer.indexerDb.getDispenserInfo.resolves({
        ACTION_INDEX: 50, SOURCE, GET_ADDRESS: SOURCE, GIVE_COIN: 'BTC', GIVE_TICK: 'TEST',
        GIVE_REMAINING: '10', GET_COIN: 'BTC', GET_TICK: null, DISPENSER_STATUS: 'open',
        EXPIRATION, BLOCK_TIME, ALLOW_LIST: null, BLOCK_LIST: null
    });
    return context(built, 'DISPENSER', format, params.split('|'));
}

function buildAttestFee(){
    let built = setUpAttestHandler();
    // The emitting contract is SOURCE; the EXECUTE caller funds the fee.
    let data = v0FeeData({ SOURCE: DEST, FEE_PAYER });
    built.data = data;
    return context(built, 'ATTEST', 0, v0FeeParams(data, 'XCHAIN', '5'));
}

const ROUTES = [
    { name: 'AIRDROP', gasReads: 1, runs: [['AIRDROP', 'transfer']], build: buildAirdrop },
    { name: 'DIVIDEND', gasReads: 1, runs: [['DIVIDEND', 'transfer']], build: buildDividend },
    { name: 'SWEEP balances', gasReads: 1, runs: [['SWEEP', 'transfer'], ['SWEEP', 'transfer']], build: () => buildSweep(['1', '0', '0']), sweepsGas: true },
    { name: 'SWEEP ownership', gasReads: 1, runs: [['SWEEP_OWNERSHIP', 'ownership']],
        build: () => buildSweep(['0', '1', '0'], db => db.getAddressOwnerships.resolves(['TEST'])) },
    { name: 'SWEEP order escrow', gasReads: 1, runs: [['SWEEP', 'transfer']], build: () => marketEscrow('order', 'getOrderInfo') },
    { name: 'SWEEP swap escrow', gasReads: 1, runs: [['SWEEP', 'transfer']], build: () => marketEscrow('swap', 'getSwapInfo') },
    { name: 'SWEEP dispenser escrow', gasReads: 1, runs: [['SWEEP', 'transfer']], build: () => marketEscrow('dispenser', 'getDispenserInfo') },
    { name: 'DESTROY', gasReads: 1, runs: [['DESTROY', 'burn']], build: buildDestroy },
    { name: 'MINT to self', gasReads: 1, runs: [['MINT', 'mint']], build: () => buildMint('') },
    { name: 'MINT to another address', gasReads: 1, runs: [['MINT', 'mint']], build: () => buildMint(DEST) },
    { name: 'ISSUE mint supply on an existing token', gasReads: 0, runs: [['ISSUE_MINT_SUPPLY', 'mint']],
        build: () => buildIssueMove({ MINT_SUPPLY: '100' }) },
    { name: 'ISSUE ownership transfer', gasReads: 0, runs: [['ISSUE_TRANSFER', 'ownership']],
        build: () => buildIssueMove({ TRANSFER: DEST }) },
    { name: 'ISSUE mint supply with ownership transfer', gasReads: 0, build: () => buildIssueMove({ MINT_SUPPLY: '100', TRANSFER: DEST }),
        runs: [['ISSUE_MINT_SUPPLY', 'mint'], ['ISSUE_TRANSFER', 'ownership']] },
    { name: 'CALLBACK payout', gasReads: 0, runs: [['CALLBACK', 'transfer']], build: buildCallback },
    { name: 'STAKE v1 capability bond', gasReads: 1, runs: [['STAKE', 'stake']], build: () => buildStake(1, ['1', '500.00000000', PUBKEY]) },
    { name: 'STAKE v2 capability top-up', gasReads: 1, runs: [['STAKE', 'stake']], build: () => buildStake(2, ['2', '500.00000000', PUBKEY]) },
    { name: 'STAKE v3 contract stake', gasReads: 1, runs: [['STAKE', 'stake']], build: () => buildStake(3, ['3', '100', PUBKEY, '5', 'TEST']) },
    { name: 'BET place', gasReads: 0, runs: [['BET', 'stake']], build: buildBet, payer: DEST },
    { name: 'VOTE poll deposit', gasReads: 1, runs: [['VOTE', 'stake']], build: () => buildVote('5') },
    { name: 'XBRIDGE v0 lock', gasReads: 1, runs: [['XBRIDGE', 'transfer']], build: () => buildBridge('BTC', 0, ['0', 'DOGE', DEST, '5', 'note']) },
    { name: 'XBRIDGE v1 burn', gasReads: 1, runs: [['XBRIDGE', 'burn']], build: () => buildBridge('DOGE', 1, ['1', DEST, '2', '']) },
    { name: 'XBRIDGE v3 lock', gasReads: 0, runs: [['XBRIDGE', 'transfer']], build: () => buildBridge('BTC', 3, ['3', 'TEST', 'DOGE', DEST, '5', '']) },
    { name: 'XBRIDGE v4 burn', gasReads: 0, runs: [['XBRIDGE', 'burn']], build: () => buildBridge('DOGE', 4, ['4', 'BTC.FUFU', DEST, '2', '']) },
    { name: 'ORDER create', gasReads: 1, runs: [['ORDER_CREATE', 'trade']], build: buildOrder },
    { name: 'SWAP create', gasReads: 1, runs: [['SWAP_CREATE', 'trade']], build: buildSwap },
    { name: 'DISPENSER create', gasReads: 1, runs: [['DISPENSER_CREATE', 'trade']],
        build: () => buildDispenser(0, `0|BTC|TEST|1||10|BTC||0.01|${SOURCE}||||${EXPIRATION}|||`) },
    { name: 'DISPENSER refill', gasReads: 1, runs: [['DISPENSER_REFILL', 'trade']],
        build: () => buildDispenser(2, `2|50|20|${EXPIRATION + 86400}|||`) },
    { name: 'ATTEST request fee', gasReads: 1, runs: [['ATTEST_FEE', 'transfer']], build: buildAttestFee, payer: FEE_PAYER }
];

module.exports = { ROUTES, SOURCE, DEST, HOLDER, GAS_ID, TOKENS, EXPIRATION, wireLedger, buildIssueMove, buildDestroy };
