/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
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
 * A contract run whose caller holds a token, or whose contract has stakes, completes in the
 * real subprocess VM with the native depth rule on (regtest runs it from genesis).
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const sinon  = require('sinon');
const { bignumber } = require('mathjs');

const BTC = require('../../../src/coins/BTC.js');
const Attest = require('../../../src/actions/attest/index.js');
const { PATHS, buildVmRail } = require('../../helpers/vm_opts_rail.js');
const executeFixture = require('../actions/execute.test/helpers/fixture.js');
const launcher = require('../../integration/setup/indexer-launcher.js');
const { recordingIndexer } = require('../setup/recording_indexer.js');

// Below this activation a staked token named __proto__ hides every total from the worker.
const OWN_KEY_ARM = 'XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION';
const STAKE_STRINGS = ['STAKE_SNAPSHOT_DECIMAL_STRINGS', 'GUARD_STAKE_SNAPSHOT_DECIMAL_STRINGS'];
const RELEASE_HEIGHTS = {
    mainnet: { BTC: 982200, LTC: 3238700, DOGE: 6519700 },
    testnet: { BTC: 168720, LTC: 5175540, DOGE: 68215100 },
};

const META = "meta: { name: 'Index gate probe', description: 'Exercises VM index binding.', version: '1.0.0' }";
const CALLEE_CODE = `
function attest(){
    var id = xchain.attestation.request('http_get', 'https://example.com', 'callback', [],
        { redundancy: 1, deadlineBlocks: 10 });
    xchain.state.set('id', id);
    return id;
}
function slash(){
    xchain.state.set('slash', 'attempted');
    xchain.contract.slash('${'11'.repeat(32)}', 'TEST', '1');
    return 'slashed';
}
function plain(){ xchain.state.set('plain', 'written'); return 'ok'; }
module.exports = { ${META}, attest: attest, slash: slash, plain: plain };`;
const CALL_STEPS = {
    7: { next: 8, gas: 800000 }, 8: { next: 9, gas: 600000 },
    9: { next: 10, gas: 400000 }, 10: { next: 5, gas: 200000 },
};
function callerCode(index){
    const step = CALL_STEPS[index];
    const method = step.next === 5 ? 'attest' : 'descend';
    return `
function descend(){
    xchain.state.set('visited', '${index}');
    xchain.emit.execute({ contractIndex: ${step.next}, method: '${method}', params: [], gasLimit: ${step.gas} });
    return 'sent';
}
module.exports = { ${META}, descend: descend };`;
}

describe('contract runs for a token holder under the native depth rule @regression @tier1', function () {
    this.timeout(60000);
    let vm, results, savedArm;

    before(function () {
        savedArm = process.env[OWN_KEY_ARM];
        process.env[OWN_KEY_ARM] = '0';
        // Loud on purpose: a binding that fails to load must fail this suite, not skip it.
        const XChainVM = require('xchain-vm');
        const { isNativeDepthActive } = require('xchain-vm/src/index/height_gates/native_depth.js');
        assert.strictEqual(isNativeDepthActive('regtest', 'BTC', 100), true, 'the rule is on at the test block');
        const real = new XChainVM({ gasSchedule: BTC.GAS_SCHEDULE, gasCeiling: 1000000, execution: 'subprocess',
            limits: { maxCpuTimeMs: 30000, maxMemory: 8, maxEmissions: 50, maxStateKeys: 10000, maxStateValueSize: 65536 } });
        vm = { shutdown: () => real.shutdown(),
            beginBlock: (...args) => real.beginBlock(...args),
            endBlock: (...args) => real.endBlock(...args),
            execute: async (opts) => {
            const result = await real.execute(opts);
            results.push(result);
            return result;
        } };
    });
    after(async function () {
        if(savedArm === undefined) delete process.env[OWN_KEY_ARM]; else process.env[OWN_KEY_ARM] = savedArm;
        if(vm) await vm.shutdown();
    });
    beforeEach(function () { results = []; });
    afterEach(function () { sinon.restore(); });

    async function behaviorRun({ network, coin, blockIndex, contractIndex, method, params = [] }){
        results = [];
        const { indexer, actionsCtx, handler } = executeFixture.buildExecute();
        const config = Object.assign({}, actionsCtx.config, { NETWORK: network, COIN: coin, CHAIN: coin });
        actionsCtx.config = config;
        handler.config = config;
        const db = indexer.indexerDb;
        db.config = config;
        db.getContract = sinon.stub().callsFake(async (index) => {
            const numeric = Number(index);
            return { contract_index: numeric, code: CALL_STEPS[numeric] ? callerCode(numeric) : CALLEE_CODE,
                status_id: 1, slash_destination_id: 42 };
        });
        db.buildVmBalancesAndTokenInfo = sinon.stub().resolves({ balances: {}, tokenInfo: {} });
        db.getContractStakeRowCountForVM = sinon.stub().resolves(0);
        db.getTransactionPaymentsForVM = sinon.stub().resolves([]);
        db.getPubkeyId = sinon.stub().resolves(null);
        let nextAction = 100;
        db.createActionIndex = sinon.stub().callsFake(async () => nextAction++);
        const rows = { state: [], executions: [] };
        db.createContractState = sinon.stub().callsFake(async (row) => rows.state.push({
            contract: String(row.CONTRACT_INDEX), key: row.STATE_KEY, value: String(row.STATE_VALUE),
        }));
        db.createContractExecution = sinon.stub().callsFake(async (row) => rows.executions.push({
            contract: String(row.CONTRACT_INDEX), method: row.METHOD, status: row.STATUS || row.status,
        }));
        actionsCtx.vm = vm;
        actionsCtx.protocolChanges = { isDefined: () => true, isEnabled: async () => true };
        actionsCtx.actionExecute = handler;
        const attest = [];
        actionsCtx.actionAttest = { parse: async (actionParams, data) => {
            data['REQUEST_ID'] = actionParams[1];
            data['CONTRACT_INDEX'] = data['EMITTER'];
            const error = Attest.prototype.requestIdDerivationError.call(Attest.prototype, data);
            data['STATUS'] = error || 'valid';
            attest.push(data['STATUS']);
        } };
        const data = executeFixture.executeData({
            BLOCK_INDEX: blockIndex, BLOCK_TIME: 1700000000, ACTION_INDEX: 60,
            TX_INDEX: 1, TX_VOUT: 0, TX_HASH: 'aa'.repeat(32),
        });
        let halted = null;
        try { await handler.parse([0, contractIndex, method, ...params], data, null); }
        catch(error){ halted = error.message; }
        return {
            halted, status: data['STATUS'], error: data['VM_ERROR_MESSAGE'] || '',
            gas: String(data['VM_GAS_BILLED']), attest, rows,
            vmResults: JSON.parse(JSON.stringify(results)),
        };
    }

    for(const name of PATHS){
        it(name + ' reads the token and the stakes and settles', async function () {
            for(const off of [[], STAKE_STRINGS]){
                results = [];
                await buildVmRail({ vm, off })[name]();
                assert.strictEqual(results.length, 1);
                assert.strictEqual(results[0].success, true, results[0].error);
                const read = JSON.parse(results[0].returnValue);
                assert.deepStrictEqual(read.tokens['t:TEST'][0].SUPPLY, { mathjs: 'BigNumber', value: '5.5' });
                assert.strictEqual(read.tokens['t:TEST'][1], '7.25');
                if(name === 'deploy') continue;
                assert.deepStrictEqual(read.stakes['t:TEST'][0],
                    off.length ? { mathjs: 'BigNumber', value: '3.5' } : '3.5');
            }
        });
    }

    it('an injected numeric EXECUTE settles instead of halting the block', async function () {
        for(const contractIndex of [5, bignumber(5)]){
            results = [];
            await buildVmRail({ vm, contractIndex })['execute']();
            assert.strictEqual(results.length, 1);
            assert.strictEqual(results[0].success, true, results[0].error);
        }
    });

    for(const [coin, height] of Object.entries(RELEASE_HEIGHTS.mainnet)){
        it(coin + ' injected EXECUTE settles below, at and above the release height', async function () {
            for(const blockIndex of [height - 1, height, height + 1]){
                results = [];
                await buildVmRail({ vm, network: 'mainnet', coin, blockIndex, contractIndex: 5 }).execute();
                assert.strictEqual(results.length, 1, coin + ':' + blockIndex);
                assert.strictEqual(results[0].success, true, results[0].error);
                assert.ok(results[0].gasUsed > 0);
            }
        });
    }

    it('reproduces the old callback halt at activation and keeps below-height results identical', async function () {
        const height = RELEASE_HEIGHTS.mainnet.BTC;
        const legacyVm = (contractIndex) => ({ execute: (opts) => vm.execute({ ...opts, contractIndex }) });

        await assert.rejects(
            () => buildVmRail({ vm: legacyVm(bignumber(5)), network: 'mainnet', blockIndex: height,
                contractIndex: 5 }).execute(),
            /executor input not serializable: contractIndex holds a function/);

        async function outcome(runVm, contractIndex, blockIndex){
            results = [];
            const rail = buildVmRail({ vm: runVm, network: 'mainnet', blockIndex, contractIndex });
            const data = await rail.execute();
            return {
                result: JSON.parse(JSON.stringify(results[0])),
                status: data['STATUS'],
                gas: data['VM_GAS_BILLED'],
                state: JSON.parse(JSON.stringify(rail.db.createContractState.args)),
                execution: JSON.parse(JSON.stringify(rail.db.createContractExecution.args)),
            };
        }

        const fixedBelow = await outcome(vm, 5, height - 1);
        const oldBelow = await outcome(legacyVm(bignumber(5)), 5, height - 1);
        assert.deepStrictEqual(fixedBelow, oldBelow);

        for(const blockIndex of [height - 1, height, height + 1]){
            const fixedWire = await outcome(vm, '5', blockIndex);
            const oldWire = await outcome(legacyVm('5'), '5', blockIndex);
            assert.deepStrictEqual(fixedWire, oldWire);
        }
    });

    for(const [network, heights] of Object.entries(RELEASE_HEIGHTS)){
        for(const [coin, height] of Object.entries(heights)){
            for(const offset of [-1, 0, 1]){
                const blockIndex = height + offset;
                it(network + ' ' + coin + ' real worker binds injected indexes at ' + blockIndex, async function () {
                    const at = { network, coin, blockIndex };
                    const wire = await behaviorRun({ ...at, contractIndex: '5', method: 'attest' });
                    const injected = await behaviorRun({ ...at, contractIndex: 5, method: 'attest' });
                    const nested = await behaviorRun({ ...at, contractIndex: '7', method: 'descend' });
                    const slash = await behaviorRun({ ...at, contractIndex: 5, method: 'slash' });
                    const plainWire = await behaviorRun({ ...at, contractIndex: '5', method: 'plain' });
                    const plainInjected = await behaviorRun({ ...at, contractIndex: 5, method: 'plain' });

                    assert.strictEqual(wire.halted, null);
                    assert.strictEqual(wire.status, 'valid');
                    assert.deepStrictEqual(plainInjected, plainWire);
                    if(offset < 0){
                        assert.strictEqual(injected.halted, null);
                        assert.strictEqual(injected.status, 'failed');
                        assert.match(injected.error, /REQUEST_ID/);
                        assert.strictEqual(injected.gas, wire.gas);
                        assert.notDeepStrictEqual(injected.rows.state, wire.rows.state);
                        assert.strictEqual(nested.halted, null);
                        assert.strictEqual(nested.status, 'failed');
                        assert.match(nested.error, /EXECUTE: failed/);
                        assert.strictEqual(slash.halted, null);
                        assert.strictEqual(slash.status, 'failed');
                        assert.match(slash.error, /contractIndex mismatch: 0 vs 5/);
                    } else {
                        assert.deepStrictEqual(injected, wire);
                        assert.strictEqual(nested.halted, null);
                        assert.strictEqual(nested.status, 'valid');
                        assert.strictEqual(nested.vmResults.length, 5, 'the attesting callee ran at depth 4');
                        assert.deepStrictEqual(nested.attest, ['valid']);
                        assert.strictEqual(slash.halted, null);
                        assert.strictEqual(slash.status, 'valid');
                        assert.strictEqual(slash.error, '');
                    }
                });
            }
        }
    }

    it('whole-block processing commits the fixed callback and rolls back the old active form', async function () {
        const height = RELEASE_HEIGHTS.mainnet.BTC;
        const legacyVm = { execute: (opts) => vm.execute({ ...opts, contractIndex: bignumber(5) }) };

        async function blockAt(blockIndex, runVm){
            const ix = recordingIndexer({ firstBlock: blockIndex, lastBlock: blockIndex,
                passGroups: launcher.PASS_GROUPS });
            const rail = buildVmRail({ vm: runVm, network: 'mainnet', blockIndex, contractIndex: 5 });
            ix.actions.vm = vm;
            ix.actions.processTransaction = () => rail.execute();
            const open = ix.openBlockTransaction;
            ix.openBlockTransaction = async (block) => {
                await open.call(ix, block);
                ix.indexerDb._smtTouched = null;
                return false;
            };
            return { ix, processed: await launcher.processBlocks(ix) };
        }

        const below = await blockAt(height - 1, legacyVm);
        assert.strictEqual(below.processed, 1);
        assert.ok(below.ix.trace.includes('db.commitTransaction'));

        const oldActive = recordingIndexer({ firstBlock: height, lastBlock: height,
            passGroups: launcher.PASS_GROUPS });
        const oldRail = buildVmRail({ vm: legacyVm, network: 'mainnet', blockIndex: height, contractIndex: 5 });
        oldActive.actions.vm = vm;
        oldActive.actions.processTransaction = () => oldRail.execute();
        const open = oldActive.openBlockTransaction;
        oldActive.openBlockTransaction = async (block) => {
            await open.call(oldActive, block);
            oldActive.indexerDb._smtTouched = null;
            return false;
        };
        await assert.rejects(() => launcher.processBlocks(oldActive), /executor input not serializable/);
        assert.ok(oldActive.trace.includes('db.rollbackTransaction'));
        assert.ok(!oldActive.trace.includes('db.createBlock'));

        const fixed = await blockAt(height, vm);
        assert.strictEqual(fixed.processed, 1);
        assert.ok(fixed.ix.trace.includes('db.createBlock'));
        assert.ok(fixed.ix.trace.includes('db.commitTransaction'));
    });
});
