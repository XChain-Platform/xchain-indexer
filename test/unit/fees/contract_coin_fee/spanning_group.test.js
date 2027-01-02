// Copyright (c) 2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const sinon = require('sinon');
const { registry, UNARMED } = require('../../../../src/consensus/gate_registry.js');
const coinFee = require('../../../../src/consensus/contract_coin_fee.js');
const { FEE_DEST } = require('../fee_quote.test/helpers/quote_ctx.js');
const { B64, HASH, assemblerRow, buildHarness, assemblerData, carrierData } =
    require('../../actions/contract/deploy_deferred.test/helpers/harness.js');

const START = 100;

function group(){
    const rows = [];
    const h = buildHarness({ chunkRows: rows, ctorGas: 0 });
    Object.assign(h.indexer.config, { COIN: 'LTC', NETWORK: 'regtest',
        ADDRESS: { ...h.indexer.config.ADDRESS, FEE_DESTINATION: FEE_DEST } });
    h.indexer.util.config = h.indexer.config;
    h.db.getTokenInfo.resolves(null);
    h.db.getLatestPrice = async () => ({ price: '1', roundNumber: 7, block_timestamp: 1000 });
    h.db.recordDeployChunk.callsFake(async row => {
        if(row.STATUS === 'valid') rows.push({ action_index: row.ACTION_INDEX,
            chunk_index: row.CHUNK_INDEX, total_chunks: row.TOTAL_CHUNKS, code_part: row.CODE_PART });
    });
    h.db.getPendingDeployAssembler.resolves(null);
    return h;
}

async function beginFreeGroup(h){
    const first = carrierData({ BLOCK_INDEX: START - 2, BLOCK_TIME: 1000, ACTION_INDEX: 600, TX_OUTPUTS: [] });
    await h.handler.parse(['4', HASH, '0', '2', B64.slice(0, 40)], first, null);
    assert.strictEqual(first.STATUS, 'valid');
    assert.strictEqual(first.NATIVE_COIN_AMOUNT, undefined);
    const assembler = assemblerData({ BLOCK_INDEX: START - 1, BLOCK_TIME: 1000, TX_OUTPUTS: [] });
    await h.handler.parse(['2', HASH, '100000', ''], assembler, null);
    assert.strictEqual(assembler.STATUS, 'pending: CODE_HASH (awaiting chunks)');
    assert.strictEqual(assembler.NATIVE_COIN_AMOUNT, undefined);
    assert.strictEqual(h.db.createContractExecution.firstCall.args[0].FEE_PAYMENT_MODE, 2);
    h.db.getPendingDeployAssembler.resolves(assemblerRow({ block_index: START - 1, input_params: '' }));
}

describe('Contract upload group spanning the coin fee height @regression @tier1', function () {
    let prior;
    beforeEach(() => {
        prior = registry.getReadOverlay();
        registry.setReadOverlay((key, value) => key === coinFee.GATE
            ? { mainnet: UNARMED, testnet: UNARMED, regtest: START }
            : (prior ? prior(key, value) : value));
    });
    afterEach(() => { registry.setReadOverlay(prior || ((key, value) => value)); sinon.restore(); });

    for(const height of [START, START + 1]){
        it('charges only the completing part at ' + height, async function () {
            const h = group();
            await beginFreeGroup(h);
            const validation = sinon.spy(h.indexer.util, 'validateNativeCoinFee');
            const last = carrierData({ BLOCK_INDEX: height, BLOCK_TIME: 1000,
                TX_OUTPUTS: [{ address: FEE_DEST, value: '100' }] });
            await h.handler.parse(['4', HASH, '1', '2', B64.slice(40)], last, null);
            assert.strictEqual(last.STATUS, 'valid');
            assert.strictEqual(h.db.createContract.lastCall.args[0].STATUS, 'valid');
            assert.strictEqual(validation.callCount, 1, 'the earlier assembler base is not charged again');
            const carrierGas = h.indexer.util.vmGasCost(h.indexer.config.GAS_SCHEDULE,
                'DEPLOY_CARRIER', Buffer.byteLength(B64.slice(40)));
            assert.strictEqual(String(validation.firstCall.args[1].AMOUNT),
                String(h.indexer.util.bcmul(carrierGas, h.indexer.config.GAS_PRICE, 8)));
            assert.strictEqual(h.db.createContractExecution.lastCall.args[0].ASSEMBLER_ACTION_INDEX, 700);
            assert.strictEqual(h.db.createContractExecution.lastCall.args[0].FEE_PAYMENT_MODE, 2);
            assert.deepStrictEqual(h.ledgerWrites.flatMap(write => write.debits), []);
        });
    }
});
