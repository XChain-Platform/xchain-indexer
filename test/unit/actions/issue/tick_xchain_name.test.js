'use strict';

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
 * New names containing XCHAIN, judged through Issue.parse with the committed
 * activation row and a test overlay below, at and above a height on every chain.
 ********************************************************************/

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const sinon  = require('sinon');

const { createMockIndexer, createBaseData } = require('../../../fixtures/mocks');
const Issue = require('../../../../src/actions/issue/index.js');
const Batch = require('../../../../src/actions/batch/index.js');
const Actions = require('../../../../src/actions/index.js');
const PreflightMemo = require('../../../../src/chain/preflight_memo.js');
const { setXchainFeeHeight } = require('../../../helpers/xchain_fee_height.js');
const ProtocolChanges = require('../../../../src/protocol_changes.js');
const { XCHAIN_NAME_KEY, claimsXchainName } = require('../../../../src/actions/issue/tick_xchain_name.js');

const OWNER = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH';
const NEW_OWNER = 'mgash6jYSKAR3Q5HPpDgNX2BYr18q9N6GQ';
const FEE_TICK_ID = 1;
const REFUSED = 'invalid: TICK (reserved)';
const { UNARMED } = ProtocolChanges;
const TESTNET = { BTC: 171400, LTC: 5262600, DOGE: 68265500 };

const CASES = ['XCHAINOFFICIAL', 'xchainofficial', 'XChainOfficial', 'xChAiNwallet', 'MYXCHAINCOIN', 'THEXCHAIN', 'TAXCHAIN'];

const create = (tick) => ['0', tick, '1000', '100', '0', 'name drill', '0'].concat(Array(18).fill(''));

function tokenRow(tick, over = {}){
    return Object.assign({
        TICK: tick, TICK_ID: 9, OWNER, MAX_SUPPLY: '1000', MAX_MINT: '100',
        DECIMALS: 0, DESCRIPTION: 'older row', SUPPLY: '0',
        LOCK_MAX_SUPPLY: 0, LOCK_MINT: 0, LOCK_MINT_SUPPLY: 0, LOCK_MAX_MINT: 0,
        LOCK_DESCRIPTION: 0, LOCK_SLEEP: 0, LOCK_CALLBACK: 0, LOCK_BRIDGE: 0,
        ALLOW_LIST: null, BLOCK_LIST: null, BRIDGE_CHAINS: null, MIN_DEPTH: null,
        BRIDGED: 0, MINT_ADDRESS_MAX: 0, MINT_START_BLOCK: 0, MINT_STOP_BLOCK: 0,
        CALLBACK_BLOCK: 0, CALLBACK_TICK: null, CALLBACK_AMOUNT: 0
    }, over);
}

// Drive one ISSUE. `rows` are the tokens that exist, matched without regard to case like the database.
async function run(params, { rows = [], coin = 'BTC', network = 'testnet', block, data = {}, gas = 'GasAddress', commands } = {}){
    const indexer = createMockIndexer();
    Object.assign(indexer.config, { COIN: coin, NETWORK: network });
    if(gas) indexer.config.ADDRESS = Object.assign({}, indexer.config.ADDRESS, { GAS: gas });
    indexer.util.config = indexer.config;
    indexer.config.ADDRESS.FEE_DESTINATION = 'feeDestinationAddr111111111111111';
    indexer.util.resetLists();
    const nativeFee = sinon.stub(indexer.util, 'validateNativeCoinFee').resolves({
        valid: true, nativeCoinAmount: '1', nativeCoin: coin, oracleRound: 1
    });
    const asked = [];
    indexer.indexerDb.getTokenInfo = sinon.stub().callsFake(async (tick) => {
        asked.push(String(tick));
        return rows.find((row) => row.TICK.toLowerCase() === String(tick).toLowerCase()) ||
            (coin !== 'BTC' && String(tick).toUpperCase() === 'XCHAIN' ? tokenRow('XCHAIN', { TICK_ID: FEE_TICK_ID }) : null);
    });
    indexer.indexerDb.isValidList.resolves(true);
    indexer.indexerDb.getTickerId.resolves(FEE_TICK_ID);
    indexer.indexerDb.getAddressBalances.resolves({ [FEE_TICK_ID]: '100000000' });
    const actions = {
        config: indexer.config, util: indexer.util, mapper: indexer.mapper, decoderDb: indexer.decoderDb,
        indexerDb: indexer.indexerDb, protocolChanges: indexer.protocolChanges,
        isBatchProbeForbiddenSubAction: () => false,
    };
    const handler = new Issue(actions);
    actions.processAction = async (action, fields, row, error) => {
        assert.strictEqual(action, 'ISSUE');
        await handler.parse(fields, row, error);
    };
    const d = createBaseData(Object.assign({ ACTION: 'ISSUE', FORMAT: Number(params[0]),
        BLOCK_INDEX: block ?? TESTNET[coin], SOURCE: OWNER }, data));
    if(commands){
        d.ACTION = 'BATCH';
        d.FORMAT = 0;
        d.TX_DATA = 'BATCH|0|' + commands.map(fields => 'ISSUE|' + fields.join('|')).join(';');
        await new Batch(actions).parse(['0'], d, null);
    } else {
        await handler.parse(params, d, null);
    }
    return { status: d.STATUS, asked, indexer, nativeFee, data: d };
}

const status = async (params, opts) => (await run(params, opts)).status;

describe('XCHAIN name reservation: activation row @regression @consensus @tier1', function(){
    it('holds the per-network activation height', function(){
        const row = ProtocolChanges.get(XCHAIN_NAME_KEY);
        assert.strictEqual(row.regtest, 0);
        for(const coin of Object.keys(TESTNET)){
            for(const network of ['mainnet', 'testnet']){
                const height = row[coin + ':' + network];
                assert.ok(Number.isSafeInteger(height) && height > 0);
                assert.strictEqual(ProtocolChanges.activeAt(XCHAIN_NAME_KEY, network, coin, height - 1, null), false);
                assert.strictEqual(ProtocolChanges.activeAt(XCHAIN_NAME_KEY, network, coin, height, null), true);
            }
        }
    });
});

describe('XCHAIN name reservation: ISSUE verdicts @regression @consensus @tier1', function(){
    let prior, restoreFee;
    beforeEach(function(){
        prior = ProtocolChanges.registry.getReadOverlay();
        ProtocolChanges.registry.setReadOverlay((key, value) => key === XCHAIN_NAME_KEY
            ? { mainnet: UNARMED, testnet: UNARMED, ...Object.fromEntries(Object.entries(TESTNET).map(([coin, height]) => [coin + ':testnet', height])), regtest: 0 }
            : (prior ? prior(key, value) : value));
        restoreFee = setXchainFeeHeight(0);
    });
    afterEach(function(){
        restoreFee();
        ProtocolChanges.registry.setReadOverlay(prior || ((key, value) => value));
        sinon.restore();
    });

    for(const [coin, height] of Object.entries(TESTNET)){
        it('refuses every case mix at and above the height and none below it on ' + coin, async function(){
            for(const tick of CASES){
                assert.strictEqual(await status(create(tick), { coin, block: height - 1 }), 'valid', tick + ' below');
                assert.strictEqual(await status(create(tick), { coin, block: height }), REFUSED, tick + ' at');
                assert.strictEqual(await status(create(tick), { coin, block: height + 1 }), REFUSED, tick + ' above');
            }
        });

        it('reads the height of its own network on ' + coin, async function(){
            for(const tick of CASES)
                assert.strictEqual(await status(create(tick), { coin, network: 'mainnet', block: 100000000 }), 'valid', tick);
        });
    }

    it('reads the token table no more often below the height than for an unrelated name', async function(){
        const count = async (tick, block) => (await run(create(tick), { block })).asked.length;
        const plain = await count('UNRELATED', TESTNET.BTC);
        assert.strictEqual(await count('XCHAINOFFICIAL', TESTNET.BTC - 1), plain);
        assert.strictEqual(await count('UNRELATED', TESTNET.BTC - 1), plain);
    });

    it('refuses a sub-token whose own part contains the word, under any parent', async function(){
        const rows = [tokenRow('MYTOKEN'), tokenRow('XCHAINOLD'), tokenRow('MYTOKEN.SUB')];
        for(const tick of ['MYTOKEN.XCHAIN', 'MYTOKEN.myxchainpass', 'XCHAINOLD.XCHAIN2', 'MYTOKEN.SUB.XChain']){
            assert.strictEqual(await status(create(tick), { rows, block: TESTNET.BTC - 1 }), 'valid', tick + ' below');
            assert.strictEqual(await status(create(tick), { rows }), REFUSED, tick);
        }
    });

    it('allows a sub-token of an existing XCHAIN name whose own part is free of the word', async function(){
        const rows = [tokenRow('XCHAINOLD'), tokenRow('MYTOKEN'), tokenRow('MYTOKEN.XCHAIN')];
        for(const tick of ['XCHAINOLD.PASS', 'xchainold.pass', 'MYTOKEN.XCHAIN.PASS'])
            assert.strictEqual(await status(create(tick), { rows }), 'valid', tick);
    });

    it('allows every edit of a name that exists, in any case and by its id', async function(){
        const rows = [tokenRow('XCHAINOLD'), tokenRow('MYTOKEN'), tokenRow('MYTOKEN.XCHAIN')];
        const transfer = (tick) => { const p = create(tick); p[7] = NEW_OWNER; return p; };
        const lock = (tick) => { const p = create(tick); p[9] = '1'; return p; };
        for(const tick of ['XCHAINOLD', 'xchainold', 'MYTOKEN.XCHAIN']){
            assert.strictEqual(await status(create(tick), { rows }), 'valid', tick);
            assert.strictEqual(await status(transfer(tick), { rows }), 'valid', tick + ' transfer');
            assert.strictEqual(await status(lock(tick), { rows }), 'valid', tick + ' lock');
            assert.strictEqual(await status(['1', tick, 'edited', ''], { rows }), 'valid', tick + ' description');
        }
        rows.push(tokenRow('XCHAINOLD', { TICK: '^9' }));
        assert.strictEqual(await status(['1', '^9', 'edited', ''], { rows }), 'valid');
    });

    it('does not let the short edit formats create the name', async function(){
        for(const block of [TESTNET.BTC, TESTNET.BTC + 1])
            assert.strictEqual(await status(['1', 'XCHAINOFFICIAL', 'edited', ''], { block }), REFUSED);
    });

    it('allows system-issued rows and bridge copies', async function(){
        const rows = [tokenRow('BTC'), tokenRow('DOGE')];
        for(const tick of ['XCHAINOFFICIAL', 'BTC.XCHAINOFFICIAL', 'DOGE.XCHAIN'])
            assert.strictEqual(await status(create(tick), { rows, data: { IS_GENESIS: true } }), 'valid', tick);
    });

    it('refuses a contract emission of the name like a broadcast', async function(){
        const data = { IS_EMISSION: true };
        assert.strictEqual(await status(create('XCHAINOFFICIAL'), { data, block: TESTNET.BTC - 1 }), 'valid');
        assert.strictEqual(await status(create('XCHAINOFFICIAL'), { data }), REFUSED);
    });

    it('leaves the exact gas name to its own rule', async function(){
        // The gas address may still issue it on BTC, and the name stays reserved for anybody else.
        assert.strictEqual(await status(create('XCHAIN'), { gas: OWNER }), 'valid');
        assert.strictEqual(await status(create('XCHAIN'), {}), REFUSED);
        assert.strictEqual(await status(create('XCHAIN'), { block: TESTNET.BTC - 1 }), REFUSED);
    });


    for(const coin of ['BTC', 'LTC', 'DOGE']){
        for(const mode of ['native', 'xchain']){
            const outputs = mode === 'native' ? [{ vout: 1, address: 'feeDestinationAddr111111111111111', value: '1' }] : [];
            it('takes no fee for a refused name on ' + coin + ' in ' + mode + ' mode', async function(){
                for(const tick of ['XCHAINNEW', 'BTC']){
                    const result = await run(create(tick), { coin, data: { TX_OUTPUTS: outputs } });
                    assert.strictEqual(result.status, REFUSED);
                    const db = result.indexer.indexerDb;
                    for(const method of ['createFeeRecord', 'createDebit', 'createCredit', 'createToken'])
                        assert.strictEqual(db[method].callCount, 0, method);
                    assert.strictEqual(result.nativeFee.callCount, 0);
                }
            });

            it('takes no fee for a BATCH of refused ISSUEs on ' + coin + ' in ' + mode + ' mode', async function(){
                const result = await run([], { coin, rows: [tokenRow('PARENT')], data: { TX_OUTPUTS: outputs },
                    commands: [create('XCHAINFIRST'), create('PARENT.TAXCHAINLAST')] });
                assert.strictEqual(result.status, 'valid');
                const db = result.indexer.indexerDb;
                assert.deepStrictEqual(db.createIssue.getCalls().map(call => call.args[0].STATUS), [REFUSED, REFUSED]);
                for(const method of ['createFeeRecord', 'createDebit', 'createCredit', 'createToken'])
                    assert.strictEqual(db[method].callCount, 0, method);
                assert.strictEqual(result.nativeFee.callCount, 0);
            });

            it('charges only the accepted ISSUE in a mixed BATCH on ' + coin + ' in ' + mode + ' mode', async function(){
                const result = await run([], { coin, rows: [tokenRow('PARENT')], data: { TX_OUTPUTS: outputs },
                    commands: [create('XCHAINFIRST'), create('PARENT.PLAIN'), create('PARENT.TAXCHAINLAST')] });
                assert.strictEqual(result.status, 'valid');
                const db = result.indexer.indexerDb;
                assert.deepStrictEqual(db.createIssue.getCalls().map(call => call.args[0].STATUS), [REFUSED, 'valid', REFUSED]);
                assert.strictEqual(db.createToken.callCount, 1);
                assert.strictEqual(db.createFeeRecord.callCount, 1);
                assert.strictEqual(result.nativeFee.callCount, mode === 'native' ? 1 : 0);
                assert.strictEqual(db.createDebit.callCount, mode === 'xchain' ? 1 : 0);
            });
        }

        it('reports the name refusal before asking for a fee mode on ' + coin, async function(){
            const result = await run(create('XCHAINNEW'), { coin });
            const util = result.indexer.util;
            const ctx = {
                config: util.config, util, actionAliases: {}, _feeQuotePending: 0,
                _preflightMemo: new PreflightMemo(16),
                indexerDb: { getLatestBlockIndex: async () => TESTNET[coin], apiView(){ return this; } },
                gasTokenPresent: async () => true,
                nativeFeeMandatory: Actions.prototype.nativeFeeMandatory,
                batchProbeForbiddenSubAction: Actions.prototype.batchProbeForbiddenSubAction,
                dryRunAction: async () => ({ blockIndex: TESTNET[coin], blockTime: 1700000000,
                    status: result.status, error: null, xchainFee: null, sourceFeeBalance: '100000000' }),
            };
            const answer = await Actions.prototype.computePreflight.call(ctx, {
                action: 'ISSUE', params: create('XCHAINNEW').join('|'), source: OWNER
            });
            assert.deepStrictEqual([answer.valid, answer.status, answer.feeModeNeeded], [false, REFUSED, undefined]);
        });
    }

    it('keeps names that only resemble the word on their existing rules', async function(){
        for(const tick of ['XCHA1N', 'X-CHAIN', 'X_CHAIN', 'XCHAlN', 'CHAINX', 'XCHAI'])
            assert.strictEqual(await status(create(tick), {}), 'valid', tick);
        for(const tick of ['X CHAIN', 'XCHАIN'])
            assert.strictEqual(await status(create(tick), {}), 'invalid: TICK (character)', tick);
        assert.strictEqual(await status(create('X.CHAIN'), { rows: [tokenRow('X')] }), 'valid');
    });
});

describe('XCHAIN name reservation: the name test @regression @tier1', function(){
    it('judges the part after the last dot and skips id references', function(){
        for(const tick of ['XCHAIN', 'aXchainB', 'A.XCHAIN', 'XCHAIN.XCHAIN']) assert.strictEqual(claimsXchainName(tick), true, tick);
        for(const tick of ['^12', '^12.XCHAIN', 'XCHAIN.A', 'XCHAIN.', 'A.B', '', null, undefined, 12])
            assert.strictEqual(claimsXchainName(tick), false, String(tick));
    });
});
