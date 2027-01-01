/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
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
 * The XCHAIN fee lane, chain by chain: which payment a transaction settles by, what a
 * destroyed fee does, and what the quote surfaces tell a client.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');

const { makeUtil, makeDb, makeCtx, FEE_DEST } = require('./fee_quote.test/helpers/quote_ctx.js');
const Actions = require('../../../src/actions/index.js');
const { UNARMED } = require('../../../src/protocol_changes.js');
const { setXchainFeeHeight } = require('../../helpers/xchain_fee_height.js');
const lane = require('../../../src/consensus/xchain_fee_lane.js');
const { feeNoticeHeight } = require('../../../src/actions/actions_class/preflight_fee_lane.js');

const START = 100;
const BURN  = 'burnAddress111111111111111111111';
const COINS = ['BTC', 'LTC', 'DOGE', 'NEWCOIN'];
const at    = (height, more) => Object.assign({ BLOCK_INDEX: height, ACTION_INDEX: 5, SOURCE: 'payer', TX_OUTPUTS: [] }, more);

function utilFor(coin){
    const util = makeUtil(coin, FEE_DEST);
    util.config['ADDRESS']['BURN'] = BURN;
    return util;
}

function atStart(){
    let restore;
    beforeEach(() => { restore = setXchainFeeHeight(START); });
    afterEach(() => restore());
}

describe('XCHAIN fee lane: how a fee is paid @regression @tier1', function () {
    atStart();

    it('a coin output wins on every chain, below the height and from it on', function () {
        const outputs = [{ vout: 1, address: FEE_DEST, value: '5' }];
        for(const coin of COINS)
            for(const height of [START - 1, START])
                assert.strictEqual(utilFor(coin).detectFeePaymentMode(at(height), null, outputs), 'native', coin + ' ' + height);
    });

    it('without one, only BTC takes XCHAIN below the height and every chain takes it from there on', function () {
        for(const coin of COINS){
            assert.strictEqual(utilFor(coin).detectFeePaymentMode(at(START - 1), null, []), coin === 'BTC' ? 'xchain' : 'rejected', coin);
            assert.strictEqual(utilFor(coin).detectFeePaymentMode(at(START), null, []), 'xchain', coin);
        }
    });

    it('a chain where XCHAIN does not exist still refuses a missing coin output', async function () {
        for(const coin of ['LTC', 'DOGE', 'NEWCOIN']){
            for(const [tickId, gasToken, expected] of [[null, null, 'rejected'], [1, null, 'rejected'], [1, { TICK_ID: 1 }, 'xchain']]){
                const util = utilFor(coin);
                const data = at(START);
                await util.createFeesObject(Object.assign(makeDb({ gasToken }), { getTickerId: async () => tickId }), data, {});
                assert.strictEqual(util.detectFeePaymentMode(data, null, []), expected, coin + ' ' + tickId);
            }
        }
    });

    it('an action with no readable height keeps the old rule', function () {
        for(const data of [{}, { BLOCK_INDEX: null }, { BLOCK_INDEX: 'x' }])
            assert.strictEqual(utilFor('DOGE').detectFeePaymentMode(data, null, []), 'rejected');
    });

    it('adds no token read below the height, nor on BTC at any height', async function () {
        for(const [coin, height, reads] of [['DOGE', START - 1, 0], ['BTC', START - 1, 0], ['BTC', START, 0], ['DOGE', START, 1]]){
            let seen = 0;
            const db = Object.assign(makeDb(), { getTickerId: async () => 1, getTokenInfo: async () => { seen++; return { TICK_ID: 1 }; } });
            await utilFor(coin).createFeesObject(db, at(height), {});
            assert.strictEqual(seen, reads, coin + ' ' + height);
        }
    });

    it('the mark that XCHAIN is absent never reaches a stored or serialized action', function () {
        const data = at(START);
        lane.noteFeeToken(utilFor('LTC').config, data, null);
        assert.deepStrictEqual(Object.keys(data), Object.keys(at(START)));
        assert.strictEqual(JSON.stringify(data), JSON.stringify(at(START)));
    });
});

describe('XCHAIN fee lane: a destroyed fee @regression @tier1', function () {
    atStart();

    async function written(coin, height, method){
        const util = utilFor(coin);
        util.config['ADDRESS']['DONATE1'] = 'donate';
        const rows = { credit: [], debit: [] };
        const db = {
            config: util.config,
            createFeeRecord: async () => {},
            createCredit: async (index, tick, amount, address) => { rows.credit.push([tick, String(amount), address]); },
            createDebit:  async (index, tick, amount, address) => { rows.debit.push([tick, String(amount), address]); }
        };
        util.assertControllerCompleteness = async () => {};
        util.ledgerKeyMergeActive = () => false;
        const fees = { TICK: 'XCHAIN', AMOUNT: '1', SOURCE: 'payer', METHOD: method };
        const [credits, debits] = await util.processTransactionFees(db, [], [], fees);
        await util.processTransactionLedgerChanges(db, at(height), credits, debits);
        return rows;
    }

    it('is credited to the burn address off BTC and lowers the supply on BTC', async function () {
        const debit = [['XCHAIN', '1', 'payer']];
        for(const coin of ['LTC', 'DOGE', 'NEWCOIN'])
            assert.deepStrictEqual(await written(coin, START, 1), { credit: [['XCHAIN', '1', BURN]], debit }, coin);
        assert.deepStrictEqual(await written('BTC', START, 1), { credit: [], debit });
    });

    it('is written as before below the height', async function () {
        for(const coin of ['LTC', 'DOGE'])
            assert.deepStrictEqual((await written(coin, START - 1, 1)).credit, [], coin);
    });

    it('leaves a donated fee where it goes today', async function () {
        for(const coin of ['BTC', 'DOGE'])
            assert.deepStrictEqual((await written(coin, START, 2)).credit, [['XCHAIN', '1', 'donate']], coin);
    });

    it('does not touch a token the holder destroys, and refuses to run without a burn address', function () {
        const util = utilFor('DOGE');
        assert.deepStrictEqual(lane.withBurnCredits(util, util.config, at(START), [], [['XCHAIN', '5', 'payer']]), []);
        util.config['ADDRESS']['BURN'] = null;
        assert.throws(() => lane.withBurnCredits(util, util.config, at(START), [], [lane.destroyedFee(['XCHAIN', '1', 'payer'])]),
            /ADDRESS\.BURN is not configured on DOGE/);
    });

    // A site that debits contract gas without the mark would strand locked XCHAIN off BTC.
    it('is marked at every site that debits contract or guard gas', function () {
        const SITES = { 'actions/deploy/settle.js': 2, 'actions/deploy/deploy_chunk.js': 1, 'actions/execute/settle.js': 1,
            'utility/controller_guard.js': 1 };
        for(const [file, count] of Object.entries(SITES)){
            const text = fs.readFileSync(path.resolve(__dirname, '../../../src', file), 'utf8');
            assert.strictEqual(text.split('debits.push(xchainFeeLane.destroyedFee([').length - 1, count, file);
            assert.ok(!text.includes('debits.push(['), file + ' debits gas without the mark');
        }
    });
});

describe('XCHAIN fee lane: guard gas @regression @tier1', function () {
    atStart();

    async function guard(coin, height, gasInfo, held){
        const util = utilFor(coin);
        util.config['GAS_SCHEDULE'] = Object.assign({}, util.config['GAS_SCHEDULE'], { VM_GUARD_GAS_CEILING: 200000 });
        const verdict = { allow: true, reason: null, gasBilled: 1000, payoutLegs: null };
        const actions = { protocolChanges: { isEnabled: async () => true }, actionExecute: { runControllerGuard: async () => verdict } };
        const opts = { actionType: 'SEND', data: at(height), tick: 'TOK', from: 'payer', to: 'x', amount: '1', gasInfo,
            gasBalances: held === null ? {} : { 7: held }, seq: 0 };
        const result = await util.invokeController(actions, { config: util.config }, 5, opts,
            { actionClass: 'transfer', subject: 'token TOK' });
        return [result.error, util.bcstr(result.guardFee)];
    }

    it('is reserved on BTC only, below the height and from it on', async function () {
        for(const height of [START - 1, START])
            for(const [held, expected] of [[null, ['insufficient funds (guard gas)', '0']],
                ['1.99999999', ['insufficient funds (guard gas)', '0']], ['2', [null, '0.01']]])
                assert.deepStrictEqual(await guard('BTC', height, { TICK_ID: 7 }, held), expected, height + ' ' + held);
    });

    it('off BTC takes what the holder has and refuses nobody, below the height and from it on', async function () {
        for(const coin of ['LTC', 'DOGE', 'NEWCOIN'])
            for(const height of [START - 1, START])
                for(const [held, billed] of [[null, '0'], ['0.004', '0.004'], ['1.99999999', '0.01'], ['2', '0.01']])
                    assert.deepStrictEqual(await guard(coin, height, { TICK_ID: 7 }, held), [null, billed], [coin, height, held].join(' '));
    });

    it('is capped at what an XCHAIN-paid fee leaves where the guard runs before the fee', function () {
        const view = (coin, height, held, outputs, mark) => {
            const util = utilFor(coin), data = at(height, { TX_OUTPUTS: outputs });
            if(mark) lane.noteFeeToken(util.config, data, null);
            const balances = { 7: held };
            const seen = lane.guardBalances(util, util.config, data, { TICK_ID: 7, AMOUNT: '0.05' }, balances);
            assert.strictEqual(balances[7], held, 'the balances of the action stay as they are');
            return util.bcstr(seen[7]);
        };
        const coinPaid = [{ vout: 1, address: FEE_DEST, value: '5' }];
        assert.strictEqual(view('DOGE', START, '0.052', []), '0.002');
        assert.strictEqual(view('DOGE', START, '0.052', coinPaid), '0.052', 'a coin payer owes no XCHAIN');
        assert.strictEqual(view('DOGE', START, '0.049', []), '0.049', 'a fee nobody can pay is refused later');
        assert.strictEqual(view('DOGE', START - 1, '0.052', []), '0.052', 'below the height');
        assert.strictEqual(view('BTC', START, '0.052', []), '0.052', 'BTC reserves instead');
        assert.strictEqual(view('LTC', START, '0.052', [], true), '0.052', 'no XCHAIN on the chain');
    });

    it('costs nothing where XCHAIN does not exist', async function () {
        for(const height of [START - 1, START])
            assert.deepStrictEqual(await guard('LTC', height, null, null), [null, '0'], String(height));
    });
});

describe('XCHAIN fee lane: what a client is told @regression @tier1', function () {
    atStart();

    async function schedule(coin, blockIndex, gasToken){
        const { ctx } = makeCtx(utilFor(coin), makeDb({ blockIndex, gasToken }));
        const { xchainFeeAccepted, xchainFeeStartHeight, feeModeRequiredHeight, feeModes } = await Actions.prototype.getFeeSchedule.call(ctx);
        return { xchainFeeAccepted, xchainFeeStartHeight, feeModeRequiredHeight, feeModes };
    }

    it('the fee schedule names the open ways to pay and the height', async function () {
        const from     = (coin) => Math.max(0, START - { LTC: 24, DOGE: 60 }[coin]);
        const both     = { xchainFeeAccepted: true,  xchainFeeStartHeight: START, feeModeRequiredHeight: from('DOGE'), feeModes: ['native', 'xchain'] };
        const coinOnly = { xchainFeeAccepted: false, xchainFeeStartHeight: START, feeModeRequiredHeight: from('DOGE'), feeModes: ['native'] };
        assert.deepStrictEqual(await schedule('DOGE', START - 1, { TICK_ID: 1 }), coinOnly);
        assert.deepStrictEqual(await schedule('DOGE', START, { TICK_ID: 1 }), both);
        assert.deepStrictEqual(await schedule('LTC', START, null), { ...coinOnly, feeModeRequiredHeight: from('LTC') }, 'no XCHAIN on the chain');
        assert.deepStrictEqual(await schedule('BTC', START - 1, { TICK_ID: 1 }), { ...both, feeModeRequiredHeight: null });
    });

    it('an unset height is told as null', function () {
        const restore = setXchainFeeHeight(UNARMED);
        try { assert.deepStrictEqual([lane.startHeight(utilFor('DOGE').config), feeNoticeHeight(utilFor('DOGE').config)], [null, null]); } finally { restore(); }
    });
});
