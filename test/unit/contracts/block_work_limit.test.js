'use strict';

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const crypto = require('crypto');
const sinon = require('sinon');
const Utility = require('../../../src/utility.js');
const work = require('../../../src/consensus/contract_work_limit.js');
const Execute = require('../../../src/actions/execute/index.js');
const Deploy = require('../../../src/actions/deploy/index.js');
const blockParse = require('../../../src/XChainIndexer/block_parse.js');
const { ATTEST_MAX_EXPIRIES_PER_BLOCK } = require('../../../src/protocol/constants.js');
const { buildExecute, executeData } = require('../actions/execute.test/helpers/fixture.js');
const { VALID_CODE, VALID_CODE_B64, deployData, freshDeploySuite } =
    require('../actions/contract/deploy.test/helpers/deploy_suite.js');

function handler(coin, cap){
    const fixture = {
        config: {
            NETWORK: 'regtest', COIN: coin,
            GAS_PRICE: '0.00001',
        },
        indexerDb: {},
        util: new Utility(),
    };
    if(cap !== undefined) fixture.config.CONTRACT_WORK_CAP = cap;
    return fixture;
}

function root(over){
    return Object.assign({
        BLOCK_INDEX: 1, CALL_DEPTH: 0,
        EMISSION_LIMIT_LEDGER: { count: 0 },
    }, over || {});
}

describe('contract work limit @regression @tier1', function(){
    it('uses the per-coin cap and reserves one maximum call at admission', function(){
        for(const row of [
            ['BTC', 100000000], ['LTC', 25000000], ['DOGE', 10000000],
        ]){
            const h = handler(row[0]);
            work.resetBlock(h.indexerDb);
            h.indexerDb._contractWorkUnits = row[1] - work.MAX_CALL_WORK_UNITS;
            assert.strictEqual(work.beginRootRun(h, root()).admitted, true, row[0] + ' fits');
            h.indexerDb._contractWorkUnits++;
            assert.strictEqual(work.beginRootRun(h, root()).admitted, false, row[0] + ' does not fit');
        }
    });

    it('adds base, billed gas and every nested emission after a root run', function(){
        const h = handler('BTC', 100000000);
        work.resetBlock(h.indexerDb);
        const data = root();
        const ticket = work.beginRootRun(h, data);
        work.reserveEmission(h, data);
        work.reserveEmission(h, data);
        assert.strictEqual(work.finishRootRun(h, data, ticket, 1234), 141234);
        assert.strictEqual(h.indexerDb._contractWorkUnits, 141234);
    });

    it('prices VOTE items without changing the existing call maximum', function(){
        assert.deepStrictEqual(work.ITEM_UNITS, {
            VOTE_OPTION: 3000,
            VOTE_SELECTION: 3000,
        });
        assert.strictEqual(work.MAX_CALL_WORK_UNITS, 5320000);
    });

    it('reserves one maximum call at admission so an ordinary call cannot cross the block cap', function(){
        const h = handler('BTC', 100000000);
        work.resetBlock(h.indexerDb);
        h.indexerDb._contractWorkUnits = 100000000 - work.MAX_CALL_WORK_UNITS;
        assert.strictEqual(work.beginRootRun(h, root()).admitted, true);
        h.indexerDb._contractWorkUnits++;
        assert.strictEqual(work.beginRootRun(h, root()).admitted, false);
    });

    it('keeps every guard in an already-reserved call admitted as prior guards finish', function(){
        const h = handler('BTC', 100000000);
        work.resetBlock(h.indexerDb);
        h.indexerDb._contractWorkUnits = 100000000 - work.MAX_CALL_WORK_UNITS;
        const data = root();
        assert.strictEqual(work.beginRootRun(h, data).admitted, true);
        const firstGuard = work.beginRootRun(h, data, { forceRoot: true, countEmissions: false });
        assert.strictEqual(firstGuard.admitted, true);
        work.finishRootRun(h, data, firstGuard, 1);
        assert.strictEqual(work.beginRootRun(h, data,
            { forceRoot: true, countEmissions: false }).admitted, true);
    });

    it('counts items on top of an emission and refuses before one call exceeds its reservation', function(){
        const h = handler('BTC', 100000000);
        work.resetBlock(h.indexerDb);
        const data = root();
        const ticket = work.beginRootRun(h, data);
        work.noteCallGas(h, data, 1000000);
        work.reserveEmission(h, data, { VOTE_OPTION: 1000 });
        assert.strictEqual(work.finishRootRun(h, data, ticket, 1000000), 4100000);

        const tooLarge = root();
        const tooLargeTicket = work.beginRootRun(h, tooLarge);
        work.noteCallGas(h, tooLarge, 1000000);
        assert.throws(() => work.reserveEmission(h, tooLarge, { VOTE_OPTION: 1407 }),
            /contract work: call limit/);
        assert.strictEqual(tooLarge.EMISSION_LIMIT_LEDGER.count, 1,
            'the refused attempt still consumes one of the transaction emission slots');
        assert.throws(() => work.reserveEmission(h, tooLarge),
            /contract work: call limit/,
            'a refused emission consumes the call reservation instead of allowing retries');
        assert.strictEqual(work.finishRootRun(h, tooLarge,
            tooLargeTicket, 1000000), work.MAX_CALL_WORK_UNITS);
    });

    it('refuses only the four disabled contract emissions and charges each attempt once', async function(){
        const errors = {
            AIRDROP: 'invalid: AIRDROP (contract emissions disabled)',
            DIVIDEND: 'invalid: DIVIDEND (contract emissions disabled)',
            CALLBACK: 'invalid: CALLBACK (contract emissions disabled)',
            SWEEP: 'invalid: SWEEP (contract emissions disabled)',
        };
        for(const [action, expected] of Object.entries(errors)){
            const { indexer, handler } = buildExecute();
            const data = executeData({ FORMAT: 0, BLOCK_INDEX: 1 });
            await assert.rejects(
                () => handler.processEmission({ action, params: {} }, data, 0),
                error => error.message === expected);
            assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units,
                work.ROOT_RUN_UNITS + work.EMISSION_UNITS);
            assert.strictEqual(data.EMISSION_LIMIT_LEDGER.count, 1);
            await assert.rejects(
                () => handler.processEmission({ action, params: {} }, data, 1),
                error => error.message === expected);
            assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units,
                work.ROOT_RUN_UNITS + (2 * work.EMISSION_UNITS));
            assert.strictEqual(data.EMISSION_LIMIT_LEDGER.count, 2);
            sinon.assert.notCalled(indexer.indexerDb.getContractPermissions);
            sinon.assert.notCalled(indexer.indexerDb.createActionIndex);
            sinon.restore();
        }
        for(const action of ['SEND', 'ORDER', 'SWAP', 'SLASH'])
            assert.strictEqual(work.blockedEmissionError(
                { COIN: 'BTC', NETWORK: 'regtest' }, { BLOCK_INDEX: 1 }, action), null);
    });

    it('arms the bulk-emission refusal on the same six release heights only', function(){
        const rows = [
            ['BTC', 'mainnet', 982272], ['LTC', 'mainnet', 3238988],
            ['DOGE', 'mainnet', 6520420], ['BTC', 'testnet', 169121],
            ['LTC', 'testnet', 5206175], ['DOGE', 'testnet', 68219171],
        ];
        for(const [coin, network, height] of rows){
            const config = { COIN: coin, NETWORK: network };
            assert.strictEqual(work.blockedEmissionError(config,
                { BLOCK_INDEX: height - 1 }, 'AIRDROP'), null);
            assert.strictEqual(work.blockedEmissionError(config,
                { BLOCK_INDEX: height }, 'AIRDROP'),
                'invalid: AIRDROP (contract emissions disabled)');
        }
    });

    it('shares the 100-emission transaction limit across batch roots and nested calls', function(){
        const h = handler('BTC', 100000000);
        const ledger = { count: 0 };
        const first = root({ BATCH_POSITION: 0, EMISSION_LIMIT_LEDGER: ledger });
        const nested = root({ CALL_DEPTH: 1, EMISSION_LIMIT_LEDGER: ledger });
        const second = root({ BATCH_POSITION: 1, EMISSION_LIMIT_LEDGER: ledger });
        for(let i = 0; i < 60; i++) work.reserveEmission(h, first);
        for(let i = 0; i < 40; i++) work.reserveEmission(h, nested);
        assert.strictEqual(ledger.count, 100);
        assert.throws(() => work.reserveEmission(h, second), /100 emissions per transaction/);
    });

    it('exempts only attestation expiry callbacks from admission', function(){
        const h = handler('DOGE', 10000000);
        work.resetBlock(h.indexerDb);
        h.indexerDb._contractWorkUnits = 10000000;
        for(const data of [
            root({ IS_FRAMEWORK_CALLBACK: true }),
            root({ IS_CROSS_CALL: true }),
        ]){
            const ticket = work.beginRootRun(h, data);
            assert.strictEqual(ticket.admitted, false);
        }
        const expiry = root({ [work.ATTEST_EXPIRY_CALLBACK]: true });
        const ticket = work.beginRootRun(h, expiry);
        assert.strictEqual(ticket.admitted, true);
        work.finishRootRun(h, expiry, ticket, 200000);
        assert.strictEqual(h.indexerDb._contractWorkUnits, 10260000);
    });

    it('ignores dry runs and nested admission, and resets identically for retry and replay', function(){
        const a = handler('LTC', 25000000);
        const b = handler('LTC', 25000000);
        for(const h of [a, b]){
            work.resetBlock(h.indexerDb);
            const dry = root({ DRY_RUN: true });
            work.finishRootRun(h, dry, work.beginRootRun(h, dry), 1000000);
            const nested = root({ CALL_DEPTH: 2 });
            work.finishRootRun(h, nested, work.beginRootRun(h, nested), 1000000);
            const run = root();
            work.finishRootRun(h, run, work.beginRootRun(h, run), 5000);
        }
        assert.strictEqual(a.indexerDb._contractWorkUnits, 65000);
        assert.strictEqual(a.indexerDb._contractWorkUnits, b.indexerDb._contractWorkUnits);
        work.resetBlock(a.indexerDb);
        assert.strictEqual(a.indexerDb._contractWorkUnits, 0, 'retry or reorg opens a fresh block meter');
    });

    it('keeps a dry run emission tally without charging its guarded emission to the live block', async function(){
        const { indexer, actionsCtx } = buildExecute();
        actionsCtx.config.CONTRACT_WORK_CAP = work.MAX_CALL_WORK_UNITS;
        indexer.indexerDb.countContractEmissionsForExecution = sinon.stub().resolves(0);
        work.resetBlock(indexer.indexerDb);
        const ledger = { count: 0 };
        const dry = executeData({ DRY_RUN: true, EMISSION_LIMIT_LEDGER: ledger });
        const ticket = work.beginRootRun(actionsCtx, dry);
        work.reserveEmission(actionsCtx, dry);
        work.reserveEmission(actionsCtx, dry);
        work.finishRootRun(actionsCtx, dry, ticket, 500000);
        assert.strictEqual(ledger.count, 2, 'the dry run enforces its own emission limit');

        const emitted = executeData({
            CALL_DEPTH: 1, IS_EMISSION: true, CALL_PATH: '0',
            EMISSION_LIMIT_LEDGER: ledger,
        });
        const verdict = await new Execute(actionsCtx).runControllerGuard({
            actionType: 'SEND', controllerIndex: 5, tick: 'TOK',
            from: emitted.SOURCE, to: emitted.SOURCE, amount: '1',
            hostData: emitted, callDepth: 2, seq: 0,
        });
        assert.strictEqual(verdict.allow, true);
        assert.strictEqual(indexer.indexerDb._contractWorkUnits, 0,
            'a nested dry-run guard cannot mutate the live block total');
    });

    it('drops a pending guard ticket when resetBlock advances the block generation', async function(){
        const { indexer, actionsCtx } = buildExecute();
        actionsCtx.config.CONTRACT_WORK_CAP = work.MAX_CALL_WORK_UNITS;
        let releaseVm;
        let enteredVm;
        const vmEntered = new Promise(resolve => { enteredVm = resolve; });
        actionsCtx.vm.execute.callsFake(() => new Promise(resolve => {
            releaseVm = resolve;
            enteredVm();
        }));
        work.resetBlock(indexer.indexerDb);
        const data = executeData({ EMISSION_LIMIT_LEDGER: { count: 0 } });
        const pending = new Execute(actionsCtx).runControllerGuard({
            actionType: 'SEND', controllerIndex: 5, tick: 'TOK',
            from: data.SOURCE, to: data.SOURCE, amount: '1',
            hostData: data, callDepth: 0, seq: 0,
        });
        await vmEntered;
        work.resetBlock(indexer.indexerDb);
        releaseVm({
            success: false, error: 'reverted', gasUsed: 123,
            stateChanges: [], stateDeletes: [], emittedActions: [],
        });
        await pending;
        assert.strictEqual(indexer.indexerDb._contractWorkUnits, 0,
            'work from the rolled-back block cannot charge its retry');
    });

    it('refuses stale admission tickets after retry and admits a fresh generation', function(){
        const h = handler('BTC', 100000000);
        work.resetBlock(h.indexerDb);
        const stale = work.beginRootRun(h, root());
        work.resetBlock(h.indexerDb);
        assert.strictEqual(stale.admitted, false);
        assert.strictEqual(work.ticketAdmitted(h, stale), false);
        assert.strictEqual(work.ticketAdmitted(h, work.beginRootRun(h, root())), true);
    });

    it('keeps pre-activation results and the block meter untouched at every public boundary', function(){
        const rows = [
            ['BTC', 'mainnet', 982272], ['LTC', 'mainnet', 3238988],
            ['DOGE', 'mainnet', 6520420], ['BTC', 'testnet', 169121],
            ['LTC', 'testnet', 5206175], ['DOGE', 'testnet', 68219171],
        ];
        for(const [coin, network, height] of rows){
            const h = handler(coin, 0);
            h.config.NETWORK = network;
            h.indexerDb._contractWorkUnits = 77;
            const before = root({ BLOCK_INDEX: height - 1 });
            const oldTicket = work.beginRootRun(h, before);
            assert.strictEqual(oldTicket.counts, false, coin + ':' + network + ' before');
            work.finishRootRun(h, before, oldTicket, 1000000);
            assert.strictEqual(h.indexerDb._contractWorkUnits, 77);
            assert.strictEqual(work.beginRootRun(h, root({ BLOCK_INDEX: height })).admitted,
                false, coin + ':' + network + ' at');
        }
    });

    it('resets the meter when the block transaction opens', async function(){
        const { indexer } = buildExecute();
        indexer.indexerDb._contractWorkUnits = 99;
        await blockParse.openBlockTransaction.call(indexer, 1);
        assert.strictEqual(indexer.indexerDb._contractWorkUnits, 0);
    });

    it('preserves BATCH order and counts failed, out-of-gas and rolled-back attempts', function(){
        const h = handler('BTC', work.MAX_CALL_WORK_UNITS + 65000);
        work.resetBlock(h.indexerDb);
        const ledger = { count: 0 };
        const first = root({ BATCH_POSITION: 0, EMISSION_LIMIT_LEDGER: ledger });
        const firstTicket = work.beginRootRun(h, first);
        work.reserveEmission(h, first);
        assert.strictEqual(work.finishRootRun(h, first, firstTicket, 5000), 105000);
        assert.strictEqual(work.beginRootRun(h,
            root({ BATCH_POSITION: 1, EMISSION_LIMIT_LEDGER: ledger })).admitted, false);

        work.resetBlock(h.indexerDb);
        const failed = root();
        const failedTicket = work.beginRootRun(h, failed);
        work.reserveEmission(h, failed);
        work.finishRootRun(h, failed, failedTicket, 1000000);
        assert.strictEqual(h.indexerDb._contractWorkUnits, 1100000,
            'a reverted or out-of-gas run keeps its attempt and rolled-back emission work');
    });

    it('floors balance-funded gas so an exact N-gas balance always buys N', function(){
        const util = new Utility();
        assert.strictEqual(work.gasBought(util, '0.01000000', '0.00001', 1000000), 1000);
        assert.strictEqual(work.gasBought(util, '1.23456999', '0.00001', 1000000), 123456);
        assert.strictEqual(work.gasBought(util, '10', '0.00001', 1000000), 1000000);
        assert.strictEqual(work.gasBought(util, '0', '0', 1000000), 1000000);
    });

    it('retains per-item work only for VOTE options and selections', async function(){
        const h = handler('BTC', 100000000);
        assert.strictEqual(await work.countEmissionItems(h, 'AIRDROP', {}), null);
        assert.strictEqual(await work.countEmissionItems(h, 'DIVIDEND', {}), null);
        assert.strictEqual(await work.countEmissionItems(h, 'CALLBACK', {}), null);
        assert.strictEqual(await work.countEmissionItems(h, 'SWEEP', {}), null);
        assert.deepStrictEqual(await work.countEmissionItems(h, 'VOTE',
            { version: 0, options: 'yes,no,abstain' }), { VOTE_OPTION: 3 });
        assert.deepStrictEqual(await work.countEmissionItems(h, 'VOTE',
            { version: 1, ballot: '0,2' }), { VOTE_SELECTION: 2 });
    });

    it('pins each coin true worst case with ordinary calls contained and bounded expiries', function(){
        assert.strictEqual(ATTEST_MAX_EXPIRIES_PER_BLOCK, 25);
        const rows = [
            ['BTC', 100000000, 25, 233000000],
            ['LTC',  25000000, 25, 158000000],
            ['DOGE', 10000000, 25, 143000000],
        ];
        function finishMaximum(h, data){
            const rootTicket = work.beginRootRun(h, data);
            assert.strictEqual(rootTicket.admitted, true);
            for(let i = 0; i < 100; i++) work.reserveEmission(h, data);
            const guardTicket = work.beginRootRun(h, data, { forceRoot: true, countEmissions: false });
            assert.strictEqual(guardTicket.admitted, true);
            work.finishRootRun(h, data, guardTicket, 200000);
            work.finishRootRun(h, data, rootTicket, 1000000);
        }
        for(const [coin, cap, expiries, maximum] of rows){
            const h = handler(coin, cap);
            work.resetBlock(h.indexerDb);
            h.indexerDb._contractWorkUnits = cap - work.MAX_CALL_WORK_UNITS;
            finishMaximum(h, root());
            assert.strictEqual(h.indexerDb._contractWorkUnits, cap,
                coin + ' ordinary work remains within the cap');
            for(let i = 0; i < expiries; i++)
                finishMaximum(h, root({ [work.ATTEST_EXPIRY_CALLBACK]: true }));
            assert.strictEqual(h.indexerDb._contractWorkUnits, maximum, coin + ' true maximum');
        }
    });
});

describe('contract work entry points @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('refuses an EXECUTE with the common BLOCK_LIMIT status before VM entry', async function(){
        const { indexer, actionsCtx } = buildExecute();
        actionsCtx.config.GAS_PRICE = '0.00001';
        actionsCtx.config.CONTRACT_WORK_CAP = 1;
        indexer.indexerDb._contractWorkUnits = 1;
        const vm = actionsCtx.vm;
        const data = executeData({ EMISSION_LIMIT_LEDGER: { count: 0 } });
        await new Execute(actionsCtx).parse(['0', '5', 'run', ''], data, null);
        assert.strictEqual(data.STATUS, work.BLOCK_LIMIT_STATUS);
        sinon.assert.notCalled(vm.execute);
        sinon.assert.notCalled(indexer.indexerDb.createFeeRecord);
        sinon.assert.notCalled(indexer.indexerDb.createDebit);

        work.resetBlock(indexer.indexerDb);
        actionsCtx.config.CONTRACT_WORK_CAP = work.MAX_CALL_WORK_UNITS;
        const retry = executeData({ ACTION_INDEX: data.ACTION_INDEX + 1, EMISSION_LIMIT_LEDGER: { count: 0 } });
        await new Execute(actionsCtx).parse(['0', '5', 'run', ''], retry, null);
        assert.strictEqual(retry.STATUS, 'valid', 'the sender can submit the action again in a later block');
        sinon.assert.calledOnce(vm.execute);
    });

    it('refuses a DEPLOY constructor with the common BLOCK_LIMIT status before VM entry', async function(){
        const { indexer, actionsCtx } = freshDeploySuite();
        actionsCtx.config.CONTRACT_WORK_CAP = 1;
        indexer.indexerDb._contractWorkUnits = 1;
        const vm = actionsCtx.vm;
        const data = deployData({ EMISSION_LIMIT_LEDGER: { count: 0 } });
        await new Deploy(actionsCtx).parse(['0', VALID_CODE_B64, '100000', 'init'], data, null);
        assert.strictEqual(data.STATUS, work.BLOCK_LIMIT_STATUS);
        sinon.assert.calledOnce(vm.execute);
        assert.strictEqual(vm.execute.firstCall.args[0].method, '__manifest__');
    });

    it('combines constructor payment and block work limits identically on two indexers', async function(){
        async function runIndexer(coin){
            const outcomes = [];
            for(const scenario of [
                { name: 'payment', budget: 99, needed: 100, cap: work.MAX_CALL_WORK_UNITS },
                { name: 'block', budget: 100, needed: 100, cap: 1, used: 1 },
                { name: 'neither', budget: 100, needed: 100, cap: work.MAX_CALL_WORK_UNITS },
            ]){
                const { indexer, actionsCtx } = freshDeploySuite();
                actionsCtx.config.COIN = coin;
                actionsCtx.config.GAS_PRICE = '0.00001';
                actionsCtx.config.CONTRACT_WORK_CAP = scenario.cap;
                work.resetBlock(indexer.indexerDb);
                indexer.indexerDb._contractWorkUnits = scenario.used || 0;
                const source = require('xchain-vm/src/metering/source_price.js').sourceGas(VALID_CODE);
                const base = indexer.util.vmGasCost(indexer.config.GAS_SCHEDULE,
                    'DEPLOY_INLINE', Buffer.byteLength(VALID_CODE, 'utf8'));
                const least = base + source;
                indexer.util.detectFeePaymentMode = () => 'native';
                sinon.stub(indexer.util, 'validateNativeCoinFee').resolves({
                    valid: true,
                    nativeCoinAmount: String(least + scenario.budget),
                    minAcceptableAmount: String(least),
                    nativeCoin: coin,
                    oracleRound: 9,
                });
                actionsCtx.vm.readManifest.resolves({
                    success: true,
                    manifest: {
                        permissions: null, permissionsType: 'undefined',
                        maxTakeBps: null, maxTakeBpsType: 'undefined',
                        hasInitialize: true,
                        metaType: 'object',
                        metaJson: JSON.stringify({
                            name: 'Limit fixture', description: 'Limit fixture.', version: '1.0.0',
                        }),
                        metaError: false, metaOversize: false,
                    },
                    error: null,
                    sourceGas: source,
                });
                actionsCtx.vm.execute.callsFake(async options => {
                    const enough = options.gasCeiling >= source + scenario.needed;
                    return {
                        success: enough,
                        error: enough ? null : 'out_of_gas',
                        gasUsed: enough ? source + scenario.needed : options.gasCeiling,
                        stateChanges: [], stateDeletes: [], emittedActions: [],
                    };
                });
                const data = deployData({
                    ACTION_INDEX: 100 + outcomes.length,
                    EMISSION_LIMIT_LEDGER: { count: 0 },
                    TX_OUTPUTS: [{ value: '1' }],
                });
                await new Deploy(actionsCtx).parse(
                    ['0', VALID_CODE_B64, String(scenario.needed), 'init'], data, null);
                outcomes.push({
                    name: scenario.name,
                    status: data.STATUS,
                    vmCalls: actionsCtx.vm.execute.callCount,
                    gasCeiling: actionsCtx.vm.execute.called
                        ? actionsCtx.vm.execute.lastCall.args[0].gasCeiling : null,
                    workUnits: indexer.indexerDb._contractWorkUnits,
                    record: indexer.indexerDb.createContractExecution.firstCall.args[0],
                });
            }
            return outcomes;
        }

        for(const coin of ['BTC', 'LTC', 'DOGE']){
            const first = await runIndexer(coin);
            const second = await runIndexer(coin);
            assert.deepStrictEqual(first, second, coin + ' replay record');
            assert.match(first[0].status, /out_of_resource|invalid|failed/);
            assert.strictEqual(first[0].gasCeiling < first[2].gasCeiling, true);
            assert.strictEqual(first[1].status, work.BLOCK_LIMIT_STATUS);
            assert.strictEqual(first[1].vmCalls, 1);
            assert.strictEqual(first[2].status, 'valid');
            assert.strictEqual(first[2].vmCalls, 2);
        }
    });

    it('refuses a guarded transfer with BLOCK_LIMIT and no guard VM entry', async function(){
        const { indexer, actionsCtx } = buildExecute();
        actionsCtx.config.CONTRACT_WORK_CAP = 1;
        indexer.indexerDb._contractWorkUnits = 1;
        const vm = actionsCtx.vm;
        const data = executeData({ EMISSION_LIMIT_LEDGER: { count: 0 } });
        const result = await new Execute(actionsCtx).runControllerGuard({
            actionType: 'SEND', controllerIndex: 5, tick: 'TOK',
            from: data.SOURCE, to: data.SOURCE, amount: '1',
            hostData: data, callDepth: 0, seq: 0,
        });
        assert.deepStrictEqual(result, { allow: false, reason: work.BLOCK_LIMIT_REASON, gasBilled: 0 });
        sinon.assert.notCalled(vm.execute);
    });

    it('counts a guard reached from a nested emission without counting its emissions twice', async function(){
        const { indexer, actionsCtx } = buildExecute();
        actionsCtx.config.CONTRACT_WORK_CAP = work.MAX_CALL_WORK_UNITS;
        indexer.indexerDb.countContractEmissionsForExecution = sinon.stub().resolves(0);
        work.resetBlock(indexer.indexerDb);
        const data = executeData({
            CALL_DEPTH: 2, IS_EMISSION: true,
            CALL_PATH: '0>1',
            EMISSION_LIMIT_LEDGER: { count: 7 },
        });
        const result = await new Execute(actionsCtx).runControllerGuard({
            actionType: 'SEND', controllerIndex: 5, tick: 'TOK',
            from: data.SOURCE, to: data.SOURCE, amount: '1',
            hostData: data, callDepth: 3, seq: 0,
        });
        assert.strictEqual(result.allow, true);
        assert.strictEqual(indexer.indexerDb._contractWorkUnits, 60100,
            'the separate guard root adds its base and gas at nested depth');
    });

    it('carries attestation expiry exemption through the guarded emission subtree', async function(){
        const { indexer, actionsCtx } = buildExecute();
        actionsCtx.config.CONTRACT_WORK_CAP = 1;
        indexer.indexerDb.countContractEmissionsForExecution = sinon.stub().resolves(0);
        indexer.indexerDb._contractWorkUnits = 1;
        const ledger = { count: 0 };
        const callback = executeData({
            [work.ATTEST_EXPIRY_CALLBACK]: true,
            EMISSION_LIMIT_LEDGER: ledger,
        });
        assert.strictEqual(work.beginRootRun(actionsCtx, callback).admitted, true);
        const emitted = executeData({
            CALL_DEPTH: 2, IS_EMISSION: true,
            CALL_PATH: '0>1',
            EMISSION_LIMIT_LEDGER: ledger,
        });
        const result = await new Execute(actionsCtx).runControllerGuard({
            actionType: 'SEND', controllerIndex: 5, tick: 'TOK',
            from: emitted.SOURCE, to: emitted.SOURCE, amount: '1',
            hostData: emitted, callDepth: 3, seq: 0,
        });
        assert.strictEqual(result.allow, true,
            'an expiry callback must finish its synchronous guard subtree');
        sinon.assert.calledOnce(actionsCtx.vm.execute);
    });

    it('uses the smaller exact payment budget when the starting-balance limit is higher', async function(){
        const { indexer, actionsCtx } = freshDeploySuite();
        actionsCtx.config.GAS_PRICE = '0.00001';
        indexer.indexerDb.getAddressBalances.resolves({ 1: '1.01744000' });
        const vm = actionsCtx.vm;
        const data = deployData({ EMISSION_LIMIT_LEDGER: { count: 0 } });
        await new Deploy(actionsCtx).parse(['0', VALID_CODE_B64, '100000', 'init'], data, null);
        assert.strictEqual(data.STATUS, 'valid');
        assert.strictEqual(vm.execute.lastCall.args[0].gasCeiling, 1232);
    });

    it('refuses without charging XCHAIN and leaves every node with the same block result', async function(){
        async function runNode(){
            const { indexer, actionsCtx } = buildExecute();
            actionsCtx.config.GAS_PRICE = '0.00001';
            actionsCtx.config.CONTRACT_WORK_CAP = work.MAX_CALL_WORK_UNITS + 60099;
            work.resetBlock(indexer.indexerDb);
            const handler = new Execute(actionsCtx);
            const statuses = [];
            for(let i = 0; i < 2; i++){
                const data = executeData({
                    ACTION_INDEX: i + 1,
                    EMISSION_LIMIT_LEDGER: { count: 0 },
                });
                await handler.parse(['0', '5', 'run', ''], data, null);
                statuses.push(data.STATUS);
                if(i === 0){
                    assert.strictEqual(indexer.indexerDb.createFeeRecord.callCount, 1);
                    assert.strictEqual(indexer.indexerDb.createDebit.callCount, 1);
                } else {
                    assert.strictEqual(indexer.indexerDb.createFeeRecord.callCount, 1,
                        'the refused call creates no fee record');
                    assert.strictEqual(indexer.indexerDb.createDebit.callCount, 1,
                        'the refused call debits no XCHAIN');
                }
            }
            const rows = indexer.indexerDb.createContractExecution.args.map(call => call[0]);
            const fees = indexer.indexerDb.createFeeRecord.args.map(call => call[0]);
            const debits = indexer.indexerDb.createDebit.args.map(call => call.slice());
            const blockUnits = indexer.indexerDb._contractWorkUnits;
            const digest = crypto.createHash('sha256')
                .update(JSON.stringify({ statuses, rows, fees, debits, blockUnits }))
                .digest('hex');
            work.resetBlock(indexer.indexerDb);
            const replay = executeData({ ACTION_INDEX: 1, EMISSION_LIMIT_LEDGER: { count: 0 } });
            await handler.parse(['0', '5', 'run', ''], replay, null);
            return { statuses, digest, blockUnits, replay: replay.STATUS };
        }
        const a = await runNode();
        sinon.restore();
        const b = await runNode();
        assert.deepStrictEqual(a.statuses, ['valid', work.BLOCK_LIMIT_STATUS]);
        assert.strictEqual(a.digest, b.digest);
        assert.strictEqual(a.blockUnits, b.blockUnits);
        assert.strictEqual(a.replay, 'valid');
        assert.strictEqual(a.replay, b.replay);
    });
});
