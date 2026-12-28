// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

const assert = require('assert');
const Utility = require('../../../../../src/utility.js');
const guards = require('../../../../../src/actions/send/controller_guard.js');
const settlement = require('../../../../../src/actions/send/settle.js');
const destroyGuards = require('../../../../../src/actions/destroy/controller_guard.js');
const destroySettlement = require('../../../../../src/actions/destroy/settle.js');
const registry = require('../../../../../src/consensus/gate_registry');
const { createBaseData, createTokenInfo } = require('../../../../fixtures/mocks');
const { SOURCE, freshDestroySuite } = require('../destroy.test/helpers/destroy_suite.js');

function fixture(network = 'regtest'){
    const util = new Utility();
    const seen = [];
    util.maybeRunControllerGuard = async (actions, db, opts) => {
        seen.push(util.bcstr(opts.gasBalances[1]));
        return { guardFee: '1' };
    };
    util.maybeRunAddressControllerGuard = async (actions, db, opts) => {
        seen.push(util.bcstr(opts.gasBalances[1]));
        return { guardFee: '0.25' };
    };
    util.addAddressTicker = () => {};
    const handler = Object.assign({
        util, config: { NETWORK: network, COIN: 'BTC', GAS: 'XCHAIN' },
        actions: { protocolChanges: { isEnabled: async () => false } },
        indexerDb: {
            createSend: async () => {}, createDestroy: async () => {},
            getTokenInfo: async () => ({ TICK_ID: 1 }),
            getAddressBalances: async () => ({ 1: '100' })
        }
    }, guards);
    const ctx = { balances: { 1: '90', 2: '100' }, gasBalances: { 1: '100' },
        gasInfo: { TICK_ID: 1 }, gasTick: 'XCHAIN', credits: [], debits: [] };
    const data = { SOURCE: 'payer', DESTINATION: 'recipient', BLOCK_INDEX: 0,
        ACTION_INDEX: 2, TICK: 'OTHER', AMOUNT: '5', MEMO: '' };
    return { handler, ctx, data, seen };
}

async function sendLeg(f, tickId = 2){
    const token = { TICK_ID: tickId, DECIMALS: 8 };
    const guard = await f.handler.runSendGuards(0, f.data, token, f.ctx, null);
    await settlement.settleSendLeg.call(f.handler, f.data, token, f.data, f.ctx, guard.error, guard);
    return guard;
}

function reservationFixture(coin, binding){
    const f = fixture();
    const config = { NETWORK: 'regtest', COIN: coin, GAS: 'XCHAIN',
        GAS_PRICE: '0.01', GAS_SCHEDULE: { VM_GUARD_GAS_CEILING: 100 } };
    const util = new Utility();
    util.config = config;
    f.handler.util = util;
    f.handler.config = config;
    f.ctx.balances[1] = '0.5';
    f.calls = 0;
    f.handler.actions = {
        protocolChanges: { isEnabled: async () => true },
        actionExecute: { runControllerGuard: async () => {
            f.calls++;
            return { allow: true, gasBilled: 100 };
        } }
    };
    Object.assign(f.handler.indexerDb, {
        config, getTickerId: async () => 2, getAddressId: async address => address,
        getEffectiveTokenControllerForGuard: async () => binding === 'token' ? { contract_index: 7 } : null,
        getEffectiveAddressControllerForGuard: async address => address === binding ? { contract_index: 7 } : null
    });
    return f;
}

describe('Guard reservations use available running funds', function(){
    it('refuses an underfunded SEND reservation before entering the VM for each controller kind', async function(){
        for(const binding of ['token', 'payer', 'recipient']){
            const f = reservationFixture('BTC', binding);
            const guard = await f.handler.runSendGuards(0, f.data, { TICK_ID: 2 }, f.ctx, null);
            assert.strictEqual(guard.error, 'invalid: insufficient funds (guard gas)');
            assert.strictEqual(f.calls, 0);
            assert.strictEqual(f.ctx.balances[1], '0.5');
        }
    });

    it('caps SEND charges to available running funds on chains without reservations', async function(){
        for(const coin of ['LTC', 'DOGE']){
            for(const binding of ['token', 'payer', 'recipient']){
                const f = reservationFixture(coin, binding);
                const guard = await f.handler.runSendGuards(0, f.data, { TICK_ID: 2 }, f.ctx, null);
                assert.ok(!guard.error);
                assert.strictEqual(f.handler.util.bcstr(guard.guardFee), '0.5');
                assert.strictEqual(f.calls, 1);
                assert.strictEqual(f.ctx.balances[1], '0.5');
            }
        }
    });

    it('uses available running funds for the real DESTROY reservation and fee clamp', async function(){
        for(const coin of ['BTC', 'LTC', 'DOGE']){
            const f = reservationFixture(coin, 'token');
            const gas = await destroyGuards.loadGasContext.call(f.handler, f.data);
            const guard = await destroyGuards.runLegGuard.call(f.handler, f.data, { TICK_ID: 2 }, 0, gas, null, f.ctx);
            if(coin === 'BTC'){
                assert.strictEqual(guard.error, 'invalid: insufficient funds (guard gas)');
                assert.strictEqual(f.calls, 0);
            } else {
                assert.ok(!guard.error);
                assert.strictEqual(f.handler.util.bcstr(guard.guardFee), '0.5');
                assert.strictEqual(f.calls, 1);
            }
            assert.strictEqual(f.ctx.balances[1], '0.5');
        }
    });
});

describe('Guard fee running balance views', function(){
    it('registers v1.0.13 public boundaries and regtest at height zero', function(){
        const key = 'guard_gas_single_view_activation.GUARD_GAS_SINGLE_VIEW_ACTIVATION';
        const heights = {
            mainnet: { BTC: 982272, LTC: 3238988, DOGE: 6520420 },
            testnet: { BTC: 169121, LTC: 5206175, DOGE: 68219171 },
        };
        for(const coin of ['BTC', 'LTC', 'DOGE']){
            for(const [network, coins] of Object.entries(heights)){
                assert.strictEqual(registry.activeAt(key, network, coin, coins[coin] - 1, null), false);
                assert.strictEqual(registry.activeAt(key, network, coin, coins[coin], null), true);
            }
            assert.strictEqual(registry.activeAt(key, 'regtest', coin, 0, null), true);
            assert.strictEqual(registry.activeAt(key, 'regtest', coin, -1, null), false);
        }
    });

    it('passes the running SEND balance to token and both address guards', async function(){
        const f = fixture();
        await sendLeg(f);
        assert.deepStrictEqual(f.seen, ['90', '89', '88.75']);
        assert.strictEqual(f.handler.util.bcstr(f.ctx.balances[1]), '88.5');
        assert.strictEqual(f.ctx.gasBalances[1], '100');
        assert.strictEqual(f.handler.util.bcstr(f.ctx.balances[2]), '95');
    });

    it('preserves separate SEND views before activation', async function(){
        const f = fixture('mainnet');
        await sendLeg(f);
        assert.deepStrictEqual(f.seen, ['100', '99', '98.75']);
        assert.strictEqual(f.ctx.balances[1], '90');
        assert.strictEqual(f.handler.util.bcstr(f.ctx.gasBalances[1]), '98.5');
    });

    it('accounts for SEND amounts and guard charges in either funded leg order', async function(){
        for(const order of [[1, 2], [2, 1]]){
            const f = fixture();
            for(const tickId of order){
                f.data.TICK = tickId === 1 ? 'XCHAIN' : 'OTHER';
                await sendLeg(f, tickId);
            }
            assert.strictEqual(f.handler.util.bcstr(f.ctx.balances[1]), '82');
            assert.strictEqual(f.handler.util.bcstr(f.ctx.balances[2]), '95');
        }
    });

    it('pre-debits a SEND GAS amount in a clone for guard reservations', async function(){
        const f = fixture();
        await f.handler.runSendGuards(0, f.data, { TICK_ID: 1 }, f.ctx, null);
        assert.deepStrictEqual(f.seen, ['85', '84', '83.75']);
        assert.strictEqual(f.ctx.balances[1], '90');
    });

});

describe('DESTROY guard fee running balance views', function(){
    it('uses the DESTROY running balance for reservation and settlement', async function(){
        const f = fixture();
        const gas = await destroyGuards.loadGasContext.call(f.handler, f.data);
        const guard = await destroyGuards.runLegGuard.call(f.handler, f.data, { TICK_ID: 2 }, 0, gas, null, f.ctx);
        await destroySettlement.recordLeg.call(f.handler, f.data, f.data, guard.error, guard.guardFee, gas, [], f.ctx);
        assert.deepStrictEqual(f.seen, ['90']);
        assert.strictEqual(f.handler.util.bcstr(f.ctx.balances[1]), '89');
        assert.strictEqual(gas.gasBalances[1], '100');
    });

    it('pre-debits DESTROY GAS amounts only after activation without mutating the amount view', async function(){
        for(const network of ['regtest', 'mainnet']){
            const f = fixture(network);
            const gas = await destroyGuards.loadGasContext.call(f.handler, f.data);
            await destroyGuards.runLegGuard.call(f.handler, f.data, { TICK_ID: 1 }, 0, gas, null, f.ctx);
            assert.deepStrictEqual(f.seen, [network === 'regtest' ? '85' : '100']);
            assert.strictEqual(f.ctx.balances[1], '90');
        }
    });

    it('retains legacy DESTROY settlement below public activation', async function(){
        const f = fixture('testnet');
        const gas = await destroyGuards.loadGasContext.call(f.handler, f.data);
        await destroySettlement.recordLeg.call(f.handler, f.data, f.data, null, '1', gas, [], f.ctx);
        assert.strictEqual(f.ctx.balances[1], '90');
        assert.strictEqual(f.handler.util.bcstr(gas.gasBalances[1]), '99');
    });

    it('carries the shared view through the DESTROY handler in either funded leg order', async function(){
        for(const order of [[1, 2], [2, 1]]){
            const { indexer, handler } = freshDestroySuite();
            const gasTick = indexer.config.GAS;
            const seen = [], debits = [];
            indexer.indexerDb.getTokenInfo.callsFake(async tick => createTokenInfo({
                TICK: tick, TICK_ID: tick === gasTick ? 1 : 2, DECIMALS: 8
            }));
            indexer.indexerDb.getAddressBalances.callsFake(async () => ({ 1: '100', 2: '100' }));
            indexer.indexerDb.isActionAllowed.resolves(true);
            indexer.util.maybeRunControllerGuard = async (actions, db, opts) => {
                seen.push(indexer.util.bcstr(opts.gasBalances[1]));
                return { guardFee: '1' };
            };
            indexer.util.processTransactionLedgerChanges = async (db, data, credits, rows) => debits.push(...rows);
            const params = ['1', ...order.flatMap(id => [id === 1 ? gasTick : 'OTHER', '5']), ''];
            const data = createBaseData({ ACTION: 'DESTROY', FORMAT: 1, SOURCE, BLOCK_INDEX: 0 });
            await handler.parse(params, data, null);
            assert.strictEqual(data.STATUS, 'valid');
            assert.deepStrictEqual(seen, order[0] === 1 ? ['95', '94'] : ['100', '94']);
            const charged = debits.filter(row => row[0] === gasTick)
                .reduce((sum, row) => indexer.util.bcadd(sum, row[1], 8), 0);
            assert.strictEqual(indexer.util.bcstr(charged), '7');
        }
    });
});

describe('DESTROY token and address guards share one GAS balance', function(){
    // Drives one two-leg DESTROY with the token guard and SOURCE's address guard both bound.
    async function runBothGuards(network, order){
        const { indexer, handler } = freshDestroySuite();
        const { util, indexerDb, config } = indexer;
        config.NETWORK = network;
        const seen = [], debits = [];
        indexerDb.getTokenInfo.callsFake(async tick => createTokenInfo({
            TICK: tick, TICK_ID: tick === config.GAS ? 1 : 2, DECIMALS: 8
        }));
        indexerDb.getAddressBalances.callsFake(async () => ({ 1: '100', 2: '100' }));
        indexerDb.isActionAllowed.resolves(true);
        util.isFullControlActive = async () => true;
        util.maybeRunControllerGuard = async () => ({ guardFee: '1' });
        util.maybeRunFullControlAddressGuard = async (actions, db, opts) => {
            seen.push(util.bcstr(util.bcsub(opts.gasBalances[1], util.bcadd(opts.gasSpend, opts.priorGuardFee, 8), 8)));
            return { error: null, guardFee: '0.25' };
        };
        util.processTransactionLedgerChanges = async (db, data, credits, rows) => debits.push(...rows);
        const params = ['1', ...order.flatMap(id => [id === 1 ? config.GAS : 'OTHER', '5']), ''];
        const data = createBaseData({ ACTION: 'DESTROY', FORMAT: 1, SOURCE, BLOCK_INDEX: 0 });
        await handler.parse(params, data, null);
        assert.strictEqual(data.STATUS, 'valid');
        const charged = debits.filter(row => row[0] === config.GAS)
            .reduce((sum, row) => util.bcadd(sum, row[1], 8), 0);
        return { seen, charged: util.bcstr(charged) };
    }

    it('shows the address guard the GAS left by earlier legs and bills both guards in either view', async function(){
        for(const network of ['regtest', 'mainnet']){
            assert.deepStrictEqual(await runBothGuards(network, [1, 2]), { seen: ['94', '92.75'], charged: '7.5' });
            assert.deepStrictEqual(await runBothGuards(network, [2, 1]), { seen: ['99', '92.75'], charged: '7.5' });
        }
    });
});

describe('DESTROY guards refuse a GAS amount the raw debit cannot parse', function(){
    // One GAS leg whose AMOUNT the caller chooses, through the token guard and then
    // SOURCE's own address guard when fullControl is on.
    async function runAmount(network, amount, fullControl){
        const f = fixture(network);
        f.handler.util.isFullControlActive = async () => fullControl;
        f.handler.util.maybeRunFullControlAddressGuard = async () => ({ error: null, guardFee: '0.25' });
        f.data.AMOUNT = amount;
        const gas = await destroyGuards.loadGasContext.call(f.handler, f.data);
        const guard = await destroyGuards.runLegGuard.call(f.handler, f.data, { TICK_ID: 1 }, 0, gas, null, f.ctx);
        return { error: guard.error, fee: f.handler.util.bcstr(guard.guardFee), seen: f.seen };
    }

    it('returns the AMOUNT format refusal instead of throwing', async function(){
        for(const amount of ['1.+5', '1 ', 'abc']){
            assert.deepStrictEqual(await runAmount('regtest', amount, false),
                { error: 'invalid: AMOUNT (format)', fee: '0', seen: [] });
            assert.strictEqual((await runAmount('mainnet', amount, true)).error, 'invalid: AMOUNT (format)');
        }
    });

    it('keeps the verdict, fee and balance view for amounts that parse', async function(){
        for(const amount of ['5', '0.00000001', '0x10', null]){
            const util = new Utility();
            const left = util.bcstr(util.bcsub('90', amount, 18));
            assert.deepStrictEqual(await runAmount('regtest', amount, false), { error: null, fee: '1', seen: [left] });
            assert.deepStrictEqual(await runAmount('regtest', amount, true), { error: null, fee: '1.25', seen: [left] });
            assert.deepStrictEqual(await runAmount('mainnet', amount, true), { error: null, fee: '1.25', seen: ['100'] });
        }
    });
});
