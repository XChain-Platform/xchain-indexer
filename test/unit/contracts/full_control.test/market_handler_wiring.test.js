'use strict';

const assert = require('assert');
const sinon = require('sinon');
const { createMockIndexer, createBaseData, createTokenInfo } = require('../../../fixtures/mocks');
const { OWNER_ADDR, BLOCK_TIME, EXPIRATION, makeParams, makeOrderContext } =
    require('../../actions/market/order.test/helpers/order_context.js');
const { ALICE, feedInfo } = require('../../actions/bridge/bet.test/helpers/bet_fixtures.js');
const Address = require('../../../../src/actions/address.js');
const Bet = require('../../../../src/actions/bet/index.js');
const Swap = require('../../../../src/actions/swap/index.js');

const GET_TOKEN = createTokenInfo({ TICK: 'GET', TICK_ID: 2, DECIMALS: 0 });
const GAS_TOKEN = createTokenInfo({ TICK: 'XCHAIN', TICK_ID: 99, DECIMALS: 0 });

function makeSwapContext(){
    const indexer = createMockIndexer();
    const actionsCtx = {
        config: indexer.config, util: indexer.util, mapper: indexer.mapper,
        decoderDb: indexer.decoderDb, indexerDb: indexer.indexerDb,
        protocolChanges: { isDefined: sinon.stub().returns(true), isEnabled: sinon.stub().resolves(true) },
        processAction: sinon.stub().resolves()
    };
    const swap = new Swap(actionsCtx);
    indexer.indexerDb.getTokenInfo.callsFake(async tick => {
        if(tick === 'GIVE') return createTokenInfo({ TICK: 'GIVE', TICK_ID: 1, DECIMALS: 0 });
        if(tick === 'GET') return GET_TOKEN;
        if(tick === 'XCHAIN') return GAS_TOKEN;
        return null;
    });
    indexer.indexerDb.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
    indexer.indexerDb.isActionAllowed.resolves(true);
    indexer.indexerDb.getTickerId.resolves(99);
    return { indexer, actionsCtx, swap };
}

function exactBalanceFees(indexer){
    sinon.stub(indexer.util, 'getUnifiedExpirationFee').returns({ gasCost: 1, fee: '1' });
    sinon.stub(indexer.util, 'detectFeePaymentMode').returns('xchain');
}

// The source account's binding was resolved for this class, so the action really reached the guard.
function assertSourceControllerLookup(indexer, actionClass){
    sinon.assert.calledOnce(indexer.indexerDb.getEffectiveAddressControllerForGuard);
    assert.strictEqual(indexer.indexerDb.getEffectiveAddressControllerForGuard.firstCall.args[1], actionClass);
}

function makeAddressContext(){
    const indexer = createMockIndexer();
    const actionsCtx = {
        config: indexer.config, util: indexer.util, mapper: indexer.mapper,
        decoderDb: indexer.decoderDb, indexerDb: indexer.indexerDb,
        protocolChanges: { isDefined: sinon.stub().returns(true), isEnabled: sinon.stub().resolves(true) },
        processAction: sinon.stub().resolves(),
        actionExecute: { runControllerGuard: sinon.stub().rejects(new Error('controller failed')) }
    };
    return { indexer, actionsCtx, address: new Address(actionsCtx) };
}

function makeBetContext(){
    const indexer = createMockIndexer();
    const actionsCtx = {
        config: indexer.config, util: indexer.util, mapper: indexer.mapper,
        decoderDb: indexer.decoderDb, indexerDb: indexer.indexerDb,
        protocolChanges: indexer.protocolChanges, processAction: sinon.stub().resolves()
    };
    const bet = new Bet(actionsCtx);
    indexer.indexerDb.getBetFeedInfo.resolves(feedInfo({ TICK: 'XCHAIN' }));
    indexer.indexerDb.getTokenInfo.resolves(GAS_TOKEN);
    indexer.indexerDb.getAddressBalances.resolves({ 99: '6.001' });
    indexer.indexerDb.getTickerId.resolves(99);
    sinon.stub(indexer.util, 'processTransactionLedgerChanges').resolves();
    return { indexer, bet };
}

describe('full-control market handler wiring', function () {
    afterEach(() => sinon.restore());

    it('ORDER stays valid when gas-token spend and fee consume the exact balance', async function () {
        const { indexer, order } = makeOrderContext();
        indexer.indexerDb.getTokenInfo.withArgs('XCHAIN', sinon.match.any, sinon.match.any).resolves(GAS_TOKEN);
        indexer.indexerDb.getAddressBalances.resolves({ 20: '1000', 99: '7' });
        exactBalanceFees(indexer);
        const data = createBaseData({ ACTION: 'ORDER', FORMAT: 0, SOURCE: OWNER_ADDR, BLOCK_TIME });
        const params = makeParams(`0|BTC|XCHAIN|6||BTC|PEPECASH|1||${OWNER_ADDR}|${EXPIRATION}|||`);
        await order.parse(params, data, null);
        assert.strictEqual(data['STATUS'], 'valid');
        assertSourceControllerLookup(indexer, 'trade');
    });

    it('SWAP stays valid when gas-token spend and fee consume the exact balance', async function () {
        const { indexer, swap } = makeSwapContext();
        indexer.indexerDb.getAddressBalances.resolves({ 2: '1000', 99: '7' });
        exactBalanceFees(indexer);
        const data = createBaseData({ ACTION: 'SWAP', FORMAT: 0, SOURCE: OWNER_ADDR, BLOCK_TIME });
        const params = ['0', 'BTC', 'XCHAIN', '6', '', 'BTC', 'GET', '1', '', OWNER_ADDR,
            String(EXPIRATION), '', '', ''];
        await swap.parse(params, data, null);
        assert.strictEqual(data['STATUS'], 'valid');
        assertSourceControllerLookup(indexer, 'trade');
    });

    it('BET stays valid when gas-token stake and fee consume the exact balance', async function () {
        const { indexer, bet } = makeBetContext();
        const data = createBaseData({ ACTION: 'BET', FORMAT: 2, SOURCE: ALICE, BLOCK_TIME });
        await bet.parse(['2', '5', '0', '6', ''], data, null);
        assert.strictEqual(data['STATUS'], 'valid');
        assertSourceControllerLookup(indexer, 'stake');
    });

});

describe('full-control market handler wiring', function () {
    afterEach(() => sinon.restore());

    it('ORDER surfaces a source account controller refusal', async function () {
        const { indexer, actionsCtx, order } = makeOrderContext();
        indexer.indexerDb.config = {
            GAS: 'XCHAIN', GAS_PRICE: '0.00001', GAS_SCHEDULE: { VM_GUARD_GAS_CEILING: 200000 }
        };
        indexer.indexerDb.getEffectiveAddressControllerForGuard.resolves({ contract_index: 9 });
        actionsCtx.actionExecute = { runControllerGuard: sinon.stub().resolves({
            allow: false, reason: 'source refused', gasBilled: 0
        }) };
        const data = createBaseData({ ACTION: 'ORDER', FORMAT: 0, SOURCE: OWNER_ADDR, BLOCK_TIME });
        const params = makeParams(`0|BTC|RAREPEPE|1||BTC|PEPECASH|1||${OWNER_ADDR}|${EXPIRATION}|||`);
        await order.parse(params, data, null);
        assert.strictEqual(data['STATUS'], 'invalid: source refused');
        assert.strictEqual(actionsCtx.actionExecute.runControllerGuard.firstCall.args[0].actionType, 'ORDER_CREATE');
    });

    it('SWAP surfaces a source account controller refusal', async function () {
        const { indexer, actionsCtx, swap } = makeSwapContext();
        indexer.indexerDb.config = {
            GAS: 'XCHAIN', GAS_PRICE: '0.00001', GAS_SCHEDULE: { VM_GUARD_GAS_CEILING: 200000 }
        };
        indexer.indexerDb.getAddressBalances.resolves({ 1: '100', 2: '100', 99: '100' });
        indexer.indexerDb.getEffectiveAddressControllerForGuard.resolves({ contract_index: 9 });
        actionsCtx.actionExecute = { runControllerGuard: sinon.stub().resolves({
            allow: false, reason: 'source refused', gasBilled: 0
        }) };
        const data = createBaseData({ ACTION: 'SWAP', FORMAT: 0, SOURCE: OWNER_ADDR, BLOCK_TIME });
        const params = ['0', 'BTC', 'GIVE', '1', '', 'BTC', 'GET', '1', '', OWNER_ADDR,
            String(EXPIRATION), '', '', ''];
        await swap.parse(params, data, null);
        assert.strictEqual(data['STATUS'], 'invalid: source refused');
        assert.strictEqual(actionsCtx.actionExecute.runControllerGuard.firstCall.args[0].actionType, 'SWAP_CREATE');
    });

    it('ADDRESS unbind stays valid when the bound controller would fail', async function () {
        const { indexer, actionsCtx, address } = makeAddressContext();
        indexer.indexerDb.getEffectiveAddressController.resolves({
            action_index: 1700, contract_index: 1500, is_unbind: 0,
            cooldown_blocks: 144, cooldown_end_block: null
        });
        indexer.indexerDb.getEffectiveAddressControllerForGuard.resolves({ contract_index: 1500 });
        const data = createBaseData({ ACTION: 'ADDRESS', FORMAT: 1, ACTION_INDEX: 1802, BLOCK_INDEX: 900 });
        await address.parse(['1', '', 'transfer', '144', '1', ''], data, null);
        assert.strictEqual(data['STATUS'], 'valid');
        sinon.assert.notCalled(actionsCtx.actionExecute.runControllerGuard);
        assert.strictEqual(indexer.indexerDb.recordAddressControllerEvent.firstCall.args[0].is_unbind, 1);
    });
});
