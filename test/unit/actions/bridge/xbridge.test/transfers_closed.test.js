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
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const XBridge = require('../../../../../src/actions/xbridge/index.js');
const gateRegistry = require('../../../../../src/consensus/gate_registry.js');
const { createTokenInfo } = require('../../../../fixtures/mocks.js');
const {
    DEST, BRIDGE_BTC, XCHAIN_TICK_ID, TOKEN_TICK_ID,
    makeHandler, makeData,
} = require('./helpers/xbridge_context.js');

const KEY = 'cross_chain_transfers_closed_activation.CROSS_CHAIN_TRANSFERS_CLOSED_ACTIVATION';
const CLOSED = 'invalid: XBRIDGE (new cross-chain transfers closed)';

function gateAt(height){
    sinon.stub(gateRegistry, 'activeAt').callsFake((key, network, coin, blockIndex) =>
        key === KEY ? Number(blockIndex) >= height : true);
}

function tokenLock(handler, blockIndex){
    const data = makeData(3, 'BTC', { BLOCK_INDEX: blockIndex });
    return handler.parse(['3', 'FUFU', 'DOGE', DEST, '2', ''], data, null).then(() => data);
}

describe('XBRIDGE new cross-chain transfers closed @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('pins the registry row to the release heights on both public networks', function(){
        const row = gateRegistry.get(KEY);
        assert.deepStrictEqual(row, {
            mainnet: 9999999999, 'BTC:mainnet': 982272, 'LTC:mainnet': 3238988, 'DOGE:mainnet': 6520420,
            testnet: 9999999999, 'BTC:testnet': 169121, 'LTC:testnet': 5206175, 'DOGE:testnet': 68219171,
            regtest: 9999999999,
        });
        for(const [network, heights] of Object.entries({
            mainnet: { BTC: 982272, LTC: 3238988, DOGE: 6520420 },
            testnet: { BTC: 169121, LTC: 5206175, DOGE: 68219171 },
        })) for(const [coin, height] of Object.entries(heights)){
            assert.strictEqual(gateRegistry.activeAt(KEY, network, coin, height - 1, null), false);
            assert.strictEqual(gateRegistry.activeAt(KEY, network, coin, height, null), true);
        }
    });

    it('pins the distinct consensus status', function(){
        assert.strictEqual(XBridge.VERDICTS.NEW_TRANSFERS_CLOSED, CLOSED);
    });

    it('allows the last lock below the height and refuses a token lock at it', async function(){
        gateAt(101);
        const before = makeHandler();
        before.indexerDb.getTokenInfo.resolves(createTokenInfo({
            TICK: 'FUFU', TICK_ID: TOKEN_TICK_ID, DECIMALS: 2, BRIDGE_CHAINS: 'DOGE', MIN_DEPTH: 3,
        }));
        before.indexerDb.getAddressBalances.resolves({ [TOKEN_TICK_ID]: '100', [XCHAIN_TICK_ID]: '10' });
        assert.strictEqual((await tokenLock(before.handler, 100))['STATUS'], 'valid');

        const at = makeHandler();
        const data = await tokenLock(at.handler, 101);
        assert.strictEqual(data['STATUS'], CLOSED);
        assert.strictEqual(at.indexerDb.getTokenInfo.callCount, 0, 'the refusal must precede token reads');
        assert.strictEqual(at.indexerDb.getAddressBalances.callCount, 0, 'the refusal must precede balance reads');
        assert.strictEqual(at.indexerDb.createDebit.callCount, 0, 'the sender must keep the token');
        assert.strictEqual(at.indexerDb.createCredit.callCount, 0, 'nothing may enter escrow');
        assert.strictEqual(at.indexerDb.setTokenBridged.callCount, 0);
        assert.strictEqual(at.indexerDb.createXbridge.firstCall.args[0]['STATUS'], CLOSED);
    });

    it('also refuses a new XCHAIN lock before any balance read', async function(){
        gateAt(101);
        const h = makeHandler();
        const data = makeData(0, 'BTC', { BLOCK_INDEX: 101 });
        await h.handler.parse(['0', 'DOGE', DEST, '2', ''], data, null);
        assert.strictEqual(data['STATUS'], CLOSED);
        assert.strictEqual(h.indexerDb.getAddressBalances.callCount, 0);
        assert.strictEqual(h.indexerDb.createDebit.callCount, 0);
    });

    it('keeps burns open so bridged copies can return to their origin', async function(){
        gateAt(101);
        assert.strictEqual((await tokenLock(makeHandler().handler, 101))['STATUS'], CLOSED);
        const coin = makeHandler({ coin: 'DOGE', noFeeDestination: true });
        coin.indexerDb.getTokenInfo.resolves(createTokenInfo({
            TICK: 'XCHAIN', TICK_ID: XCHAIN_TICK_ID, DECIMALS: 8,
        }));
        coin.indexerDb.getAddressBalances.resolves({ [XCHAIN_TICK_ID]: '100' });
        const coinData = makeData(1, 'DOGE', { BLOCK_INDEX: 101 });
        await coin.handler.parse(['1', DEST, '2', ''], coinData, null);
        assert.strictEqual(coinData['STATUS'], 'valid');
        assert.strictEqual(coin.indexerDb.createDebit.callCount, 1);

        const h = makeHandler({ coin: 'DOGE', noFeeDestination: true });
        h.indexerDb.getTokenInfo.resolves(createTokenInfo({
            TICK: 'BTC.FUFU', TICK_ID: TOKEN_TICK_ID, DECIMALS: 2, OWNER: BRIDGE_BTC,
        }));
        h.indexerDb.getAddressBalances.resolves({ [TOKEN_TICK_ID]: '100', [XCHAIN_TICK_ID]: '10' });
        const data = makeData(4, 'DOGE', { BLOCK_INDEX: 101 });
        await h.handler.parse(['4', 'BTC.FUFU', DEST, '2', ''], data, null);
        assert.strictEqual(data['STATUS'], 'valid');
        assert.strictEqual(h.indexerDb.createDebit.callCount, 1);
    });

    it('leaves already locked synthetic settlements to the settle pass', async function(){
        gateAt(101);
        assert.strictEqual((await tokenLock(makeHandler().handler, 101))['STATUS'], CLOSED);
        for(const format of [2, 5]){
            const h = makeHandler({ coin: 'DOGE' });
            const data = makeData(format, 'DOGE', { BLOCK_INDEX: 101, IS_SYNTHETIC: true });
            await h.handler.parse([String(format)], data, null);
            assert.strictEqual(data['STATUS'], undefined);
            assert.strictEqual(h.indexerDb.createXbridge.callCount, 0);
        }
    });

    it('makes fresh handlers agree after crossing and rolling back the height', async function(){
        gateAt(101);
        assert.strictEqual((await tokenLock(makeHandler().handler, 101))['STATUS'], CLOSED);
        assert.notStrictEqual((await tokenLock(makeHandler().handler, 100))['STATUS'], CLOSED);
        assert.strictEqual((await tokenLock(makeHandler().handler, 101))['STATUS'], CLOSED);
    });
});
