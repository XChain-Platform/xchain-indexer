// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const sinon = require('sinon');

const Actions = require('../../../src/actions/index.js');
const Batch = require('../../../src/actions/batch/index.js');
const { createMockIndexer, createBaseData, createTokenInfo } = require('../../fixtures/mocks.js');
const { makeUtil, makeDb, makeCtx, FEE_DEST } =
    require('../fees/fee_quote.test/helpers/quote_ctx.js');

const EXECUTE_GATE = 'XC_EXECUTE_NATIVE_METERED_GAS_REGTEST_ACTIVATION';
const SOURCE = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH';
const DESTINATION = 'mjrCrhL4qjKo1oGYJb78Lp8GoBiF6yFTZM';
const PARAMS = '0|SEND|0|XCHAIN|9|' + DESTINATION + ';EXECUTE|0|7|claim';
const DOGE_PRICES = { 'XCHAIN/USD': '1.00000000', 'DOGE/USD': '0.10000000' };

describe('BATCH native fee quote sequential state @regression @tier1', function () {
    let priorGate;

    beforeEach(function () {
        priorGate = process.env[EXECUTE_GATE];
        process.env[EXECUTE_GATE] = '100';
    });

    afterEach(function () {
        if(priorGate === undefined) delete process.env[EXECUTE_GATE];
        else process.env[EXECUTE_GATE] = priorGate;
        sinon.restore();
    });

    it('sums SEND then EXECUTE from the state SEND leaves and carries the sum into the quote', async function () {
        let indexer = createMockIndexer();
        let nextActionIndex = 10;
        let feeByActionIndex = new Map();
        let heldGas = '1.00000000';
        let util = indexer.util;
        let feeAgainstState = (action, gas, sendAmount) => {
            if(action === 'SEND')
                return { fee: '1.00000000', nextGas: util.bcadd(gas, sendAmount, 8) };
            let fee = util.bclt(gas, '7') ? gas : '7.00000000';
            return { fee, nextGas: util.bcsub(gas, fee, 8) };
        };

        indexer.indexerDb.createActionIndex.callsFake(async () => nextActionIndex++);
        indexer.indexerDb.getFeeRecord = sinon.stub().callsFake(async actionIndex => {
            let amount = feeByActionIndex.get(actionIndex);
            return amount == null ? null : { amount };
        });
        indexer.indexerDb.getAddressBalances.resolves({ 1: '1000000' });
        indexer.indexerDb.isActionAllowed.resolves(true);
        indexer.indexerDb.getTokenInfo.resolves(createTokenInfo({
            TICK: 'XCHAIN', TICK_ID: 1, DECIMALS: 8
        }));

        let actionsCtx = {
            config: indexer.config,
            util,
            mapper: indexer.mapper,
            decoderDb: indexer.decoderDb,
            indexerDb: indexer.indexerDb,
            protocolChanges: indexer.protocolChanges,
            isBatchProbeForbiddenSubAction: Actions.isBatchProbeForbiddenSubAction,
            actionAliases: {},
            processAction: sinon.stub().callsFake(async (action, params, data) => {
                let staged = feeAgainstState(action, heldGas, params[2]);
                heldGas = staged.nextGas;
                if(action === 'SEND'){
                    feeByActionIndex.set(data['ACTION_INDEX'], staged.fee);
                } else if(action === 'EXECUTE'){
                    data['PROBE_SETTLED_GAS_FEE'] = staged.fee;
                }
                data['STATUS'] = 'valid';
            })
        };
        let handler = new Batch(actionsCtx);
        let data = createBaseData({
            ACTION: 'BATCH', FORMAT: 0, SOURCE,
            BLOCK_INDEX: 100, FEE_PROBE: true, GUARD_INERT: true,
            DRY_RUN: true, BATCH_FEE_QUOTE: true, BATCH_FEE_QUOTE_EXACT: true,
            TX_DATA: 'BATCH|' + PARAMS
        });

        await handler.parse(['0'], data, null);

        let independentFees = [
            feeAgainstState('SEND', '1.00000000', '9'),
            feeAgainstState('EXECUTE', '1.00000000')
        ];
        let independentTotal = independentFees.reduce(
            (total, staged) => util.bcadd(total, staged.fee, 8), util.bcnum(0));
        independentTotal = util.bcformat(independentTotal, 8);
        assert.deepStrictEqual(data['PROBE_BATCH_FEES'], [
            { action: 'SEND', xchainFee: '1.00000000' },
            { action: 'EXECUTE', xchainFee: '7.00000000' }
        ]);
        assert.strictEqual(independentTotal, '2.00000000');

        let quoteUtil = makeUtil('DOGE', FEE_DEST);
        let run = {
            status: 'valid', error: null, xchainFee: null,
            blockIndex: 100, blockTime: 1000,
            batchFees: data['PROBE_BATCH_FEES'],
            subCommands: data['PROBE_SUB_VERDICTS']
        };
        let built = makeCtx(quoteUtil, makeDb({ prices: DOGE_PRICES, blockIndex: 100 }), { dryRun: run });
        let quote = await built.ctx.computeFeeQuote.call(built.ctx, {
            action: 'BATCH', params: PARAMS, source: SOURCE
        }, true);

        assert.strictEqual(quote.batchStagedXchainFee, '8.00000000');
        assert.notStrictEqual(quote.batchStagedXchainFee, independentTotal);
        assert.strictEqual(quote.requiredFeeNative, '10.10000000');
    });
});
