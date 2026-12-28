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
//
// What the account controller charges, what it is not asked, and what it can never hold.

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const { createBaseData, createMockIndexer } = require('../../../fixtures/mocks');
const { ROUTES, SOURCE, DEST, EXPIRATION, GAS_ID, buildDestroy, buildIssueMove } = require('./helpers/outflow_routes.js');
const { ALLOW, REFUSE, bindAccountController, runRoute, debits } = require('./helpers/account_controller.js');
const Address = require('../../../../src/actions/address.js');
const { makeOrderContext } = require('../../actions/market/order.test/helpers/order_context.js');
const { createDispenserHarness } = require('../../actions/market/dispenser.test/helpers/dispenser_harness.js');
const { makeUnstakeContext, PUBKEY } = require('../../actions/stake/unstake.test/helpers/unstake_context.js');

// The reservation is 200000 gas at 0.00001 GAS each.
const CEILING = '2';

function route(name){
    return ROUTES.find(entry => entry.name === name).build();
}

function holdGas(ctx, amount){
    ctx.db.getAddressBalances = sinon.stub().callsFake(async () => ({ 1: '1000', 2: '1000', 7: '1000', [GAS_ID]: amount }));
    return ctx;
}

describe('account controller gas reservation', function () {
    afterEach(() => sinon.restore());

    // [route, GAS the action itself takes: amount in GAS plus its protocol fee]
    const SPENDS = [
        ['STAKE v1 capability bond', '500'], ['VOTE poll deposit', '5'], ['ATTEST request fee', '5'],
        ['XBRIDGE v0 lock', '5.05'], ['CALLBACK payout', '0.051'],
        ['BET place', '0.001'], ['XBRIDGE v3 lock', '0.05'], ['ISSUE ownership transfer', '0']
    ];
    for(const [name, spend] of SPENDS){
        it(name + ' reserves the guard ceiling on top of its own GAS spend', async function () {
            let exact = bindAccountController(route(name));
            holdGas(exact, exact.util.bcadd(spend, CEILING, 8));
            await runRoute(exact);
            assert.strictEqual(exact.data['STATUS'], 'valid');

            sinon.restore();
            let short = bindAccountController(route(name));
            holdGas(short, short.util.bcsub(short.util.bcadd(spend, CEILING, 8), '0.00000001', 8));
            await runRoute(short);
            assert.strictEqual(short.data['STATUS'], 'invalid: insufficient funds (guard gas)');
            assert.strictEqual(short.runs.length, 0, 'the guard is not entered on unfunded gas');
            assert.deepStrictEqual(debits(short), []);
        });
    }

});

describe('account controller gas over several debits', function () {
    afterEach(() => sinon.restore());

    it('XBRIDGE off BTC caps guard gas at what the burn and its fee leave', async function () {
        let ctx = holdGas(bindAccountController(route('XBRIDGE v1 burn')), '2.054');
        await runRoute(ctx);
        assert.strictEqual(ctx.data['STATUS'], 'valid');
        assert.deepStrictEqual(debits(ctx).map(row => Number(row[1])), [2.054]);
    });

    it('ISSUE holds the second reservation on top of what the first guard metered', async function () {
        let both = { MINT_SUPPLY: '100', TRANSFER: DEST };
        let exact = holdGas(bindAccountController(buildIssueMove(both)), '2.01');
        await runRoute(exact);
        assert.strictEqual(exact.data['STATUS'], 'valid');
        let short = holdGas(bindAccountController(buildIssueMove(both)), '2.00999999');
        await runRoute(short);
        assert.strictEqual(short.data['STATUS'], 'invalid: insufficient funds (guard gas)');
        assert.strictEqual(short.runs.length, 1);
    });

    it('DESTROY never bills more GAS than SOURCE holds across legs', async function () {
        let burnGas = (held) => {
            let ctx = holdGas(bindAccountController(buildDestroy(), { verdict: { allow: true, reason: null, gasBilled: 200000 } }), held);
            ctx.params = ['1', 'TEST', '10', 'XCHAIN', '5', 'memo'];
            ctx.data['FORMAT'] = 1;
            return ctx;
        };
        for(const held of ['9', '8.99999999', '7', '5']){
            let ctx = await runRoute(burnGas(held));
            let spent = debits(ctx).filter(row => row[0] === 'XCHAIN').reduce((sum, row) => ctx.util.bcadd(sum, row[1], 8), '0');
            assert.ok(!ctx.util.bcgt(spent, held), held + ' held, ' + spent + ' billed');
        }
        let funded = await runRoute(burnGas('9'));
        assert.strictEqual(funded.runs.length, 2);
        assert.deepStrictEqual(debits(funded).filter(row => row[0] === 'XCHAIN').map(row => Number(row[1])), [9]);
    });
});

describe('account controller is asked once per outflow and never for a non-outflow', function () {
    afterEach(() => sinon.restore());

    it('ISSUE undoes nothing it wrote when the deed-over is refused after the mint is allowed', async function () {
        let ctx = bindAccountController(buildIssueMove({ MINT_SUPPLY: '100', TRANSFER: DEST }),
            { verdict: index => index === 0 ? ALLOW : REFUSE });
        await runRoute(ctx);
        assert.strictEqual(ctx.data['STATUS'], 'invalid: source refused');
        assert.deepStrictEqual(debits(ctx), []);
        sinon.assert.notCalled(ctx.db.createCredit);
        assert.deepStrictEqual(ctx.runs.map(request => request.seq), [0, 0], 'both runs share the leg a denial unwinds');
    });

    it('ISSUE of a new token is not an outflow of its SOURCE', async function () {
        let ctx = bindAccountController(buildIssueMove({ TICK: 'NEWTOK', MAX_SUPPLY: '1000', MINT_SUPPLY: '100', TRANSFER: DEST }), { verdict: REFUSE });
        await runRoute(ctx);
        assert.strictEqual(ctx.data['STATUS'], 'valid');
        assert.strictEqual(ctx.runs.length, 0);
    });

    it('ISSUE that edits a token without minting or deeding it is not asked', async function () {
        let ctx = bindAccountController(buildIssueMove({ DESCRIPTION: 'New text', TRANSFER: SOURCE }), { verdict: REFUSE });
        await runRoute(ctx);
        assert.strictEqual(ctx.data['STATUS'], 'valid');
        assert.strictEqual(ctx.runs.length, 0);
    });

    it('CALLBACK that pays nobody is not asked', async function () {
        let ctx = bindAccountController(route('CALLBACK payout'), { verdict: REFUSE });
        ctx.db.getHolders.resolves({ [SOURCE]: '10' });
        await runRoute(ctx);
        assert.strictEqual(ctx.data['STATUS'], 'valid');
        assert.strictEqual(ctx.runs.length, 0);
    });

    it('VOTE poll without a deposit is not asked', async function () {
        let ctx = bindAccountController(route('VOTE poll deposit'), { verdict: REFUSE });
        ctx.params[12] = '';
        await runRoute(ctx);
        assert.strictEqual(ctx.data['STATUS'], 'valid');
        assert.strictEqual(ctx.runs.length, 0);
    });
});

// A controller that refuses, one that throws, and one that meters past its ceiling.
const HOSTILE = [
    ['refuses everything', REFUSE],
    ['throws', () => { throw new Error('controller failed'); }],
    ['runs out of gas', { allow: false, reason: 'controller guard failed: out of gas', gasBilled: 0 }]
];

function addressContext(){
    let indexer = createMockIndexer();
    let actions = {
        config: indexer.config, util: indexer.util, mapper: indexer.mapper,
        decoderDb: indexer.decoderDb, indexerDb: indexer.indexerDb,
        protocolChanges: { isDefined: sinon.stub().returns(true), isEnabled: sinon.stub().resolves(true) }
    };
    return { handler: new Address(actions), actions, db: indexer.indexerDb, util: indexer.util };
}

describe('account controller never traps its owner', function () {
    afterEach(() => sinon.restore());

    for(const [behaviour, verdict] of HOSTILE){
        for(const actionClass of ['all', 'transfer', 'trade', 'burn', 'mint', 'stake', 'ownership']){
            it('ADDRESS unbind of ' + actionClass + ' stays valid when the controller ' + behaviour, async function () {
                let ctx = bindAccountController(addressContext(), { verdict });
                ctx.db.getAddressBalances.resolves({});
                ctx.db.getEffectiveAddressController.resolves({
                    action_index: 5, contract_index: 9, is_unbind: 0, cooldown_blocks: 144, cooldown_end_block: null
                });
                ctx.params = ['1', '', actionClass, '', '1', ''];
                ctx.data = createBaseData({ ACTION: 'ADDRESS', FORMAT: 1, ACTION_INDEX: 6, BLOCK_INDEX: 900 });
                await runRoute(ctx);
                assert.strictEqual(ctx.data['STATUS'], 'valid');
                assert.strictEqual(ctx.runs.length, 0);
                let event = ctx.db.recordAddressControllerEvent.firstCall.args[0];
                assert.strictEqual(event.is_unbind, 1);
                assert.deepStrictEqual(debits(ctx), [], 'the unbind costs no guard gas');
            });
        }
    }

    it('returns of SOURCE own escrow are never asked about', async function () {
        let order = makeOrderContext();
        order.indexer.indexerDb.getOrderInfo.resolves({
            ACTION_INDEX: 42, SOURCE, GIVE_TICK: 'RAREPEPE', GIVE_REMAINING: '1', GET_TICK: 'PEPECASH', ORDER_STATUS: 'open'
        });
        let dispenser = createDispenserHarness();
        dispenser.indexer.indexerDb.getDispenserInfo.resolves({
            ACTION_INDEX: 50, SOURCE, GET_ADDRESS: SOURCE, GIVE_COIN: 'BTC', GIVE_TICK: 'JDOG', GIVE_REMAINING: '10',
            GET_COIN: 'BTC', GET_TICK: null, DISPENSER_STATUS: 'open', EXPIRATION, BLOCK_TIME: 1700000000
        });
        let unstake = makeUnstakeContext();
        unstake.indexer.indexerDb.getActiveStakeByPubkey.resolves({ source_id: 42, amount: '500', activation_block: 1, capabilities: 1 });
        let returns = [
            ['ORDER', 1, order.order, order, ['1', '42', '']],
            ['DISPENSER', 1, dispenser.dispenser, dispenser, ['1', '50', '']],
            ['UNSTAKE', 0, unstake.handler, unstake, ['0', PUBKEY]]
        ];
        for(const [action, format, handler, built, params] of returns){
            let ctx = bindAccountController({
                handler, actions: built.actionsCtx, db: built.indexer.indexerDb, util: built.indexer.util, params,
                data: createBaseData({ ACTION: action, FORMAT: format, SOURCE, BLOCK_TIME: 1700000000 })
            }, { verdict: REFUSE });
            await runRoute(ctx);
            assert.strictEqual(ctx.data['STATUS'], 'valid', action);
            assert.strictEqual(ctx.runs.length, 0, action);
        }
    });
});
