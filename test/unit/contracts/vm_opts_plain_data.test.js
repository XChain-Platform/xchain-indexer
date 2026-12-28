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
 * Every option the indexer hands the contract VM is plain data. The VM halts the block as a
 * host fault on an option that holds a function once the native depth rule is on, and a
 * mathjs bignumber holds its constructor.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');
const sinon  = require('sinon');
const { bignumber } = require('mathjs');

const { functionField } = require('xchain-vm/src/process_executor/opts_guard.js');
const { buildRequestIdPreimage, buildCallIdPreimage } = require('xchain-vm/src/gateway-emit.js');
const { vmPlainData }   = require('../../../src/consensus/vm_plain_data.js');
const gateRegistry = require('../../../src/consensus/gate_registry.js');
const {
    CONTRACT_LOAD_BUDGET_GATE, checkDeployLoadBudget, quotedDeployLoadError,
} = require('../../../src/actions/contract_load_budget.js');
const contractOraclePolicy = require('../../../src/db/prices/oracle_preload_causality_gate.js');
const { listSrcTreeFiles } = require('../../helpers/src_tree_files.js');
const { PATHS, tokenInfos, buildVmRail, recordingVm } = require('../../helpers/vm_opts_rail.js');

const OWN_KEY_ARM = 'XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION';
const STAKE_STRINGS = ['STAKE_SNAPSHOT_DECIMAL_STRINGS', 'GUARD_STAKE_SNAPSHOT_DECIMAL_STRINGS'];
const LEDGER = ['VM_BALANCE_TOKENINFO'];

// The options each path may pass. A new one must be added here, and so walked below.
const COMMON = ['actionIndex', 'balances', 'blockContext', 'callDepth', 'callPath', 'caller', 'code', 'contractAddress',
    'contractIndex', 'crossChainData', 'gasCeiling', 'method', 'network', 'oracleData', 'params', 'pollData',
    'providerDeadlines', 'providerRequestBytes', 'rootActionIndex', 'state', 'tokenInfo', 'txHash'];
const FIELDS = {
    execute: [...COMMON, 'attestationData', 'contractStakeData', 'crossHops', 'isCrossCall', 'transactionPayment'].sort(),
    guard:   [...COMMON, 'attestationData', 'contractStakeData', 'isGuard'].sort(),
    deploy:  COMMON,
};

// Name the first value that JSON would not carry as it is: a function, a class instance
// (bignumber, Date, Map), an undefined member or a number JSON has no form for.
function unplain(value, at){
    if(value === null || typeof value === 'string' || typeof value === 'boolean') return null;
    if(typeof value === 'number') return Number.isFinite(value) ? null : at;
    if(typeof value !== 'object') return at;
    const proto = Object.getPrototypeOf(value);
    if(proto !== null && proto !== Object.prototype && proto !== Array.prototype) return at;
    for(const key of Reflect.ownKeys(value)){
        if(Array.isArray(value) && key === 'length') continue;
        const bad = typeof key === 'symbol' ? at : unplain(value[key], at + '.' + key);
        if(bad) return bad;
    }
    return null;
}

function withOwnKeys(value, fn){
    const saved = process.env[OWN_KEY_ARM];
    if(value === undefined) delete process.env[OWN_KEY_ARM]; else process.env[OWN_KEY_ARM] = value;
    return fn().finally(() => {
        if(saved === undefined) delete process.env[OWN_KEY_ARM]; else process.env[OWN_KEY_ARM] = saved;
    });
}

async function optsOf(name, off, ownKeys, railOptions = {}){
    const vm = recordingVm();
    // This suite inspects the populated snapshot shape. The release-policy table
    // separately drives the active null snapshot through all eight entry routes.
    const decide = contractOraclePolicy.isContractOracleRefused;
    contractOraclePolicy.isContractOracleRefused = () => false;
    try {
        await withOwnKeys(ownKeys, () => buildVmRail({ vm, off, ...railOptions })[name]());
    } finally {
        contractOraclePolicy.isContractOracleRefused = decide;
    }
    assert.strictEqual(vm.seen.length, 1, name + ' ran the VM once');
    return vm.seen[0];
}

describe('VM options are plain data on every path @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    for(const name of PATHS){
        for(const [label, off] of [['every rule on', []], ['stake decimal strings off', STAKE_STRINGS], ['token info off', LEDGER],
        ['token info and stake decimal strings off', [...LEDGER, ...STAKE_STRINGS]]]){
            it(name + ' passes no function or class instance with ' + label, async function () {
                for(const ownKeys of [undefined, '0']){
                    const opts = await optsOf(name, off, ownKeys);
                    assert.deepStrictEqual(Object.keys(opts).sort(), FIELDS[name]);
                    assert.strictEqual(functionField(opts), null);
                    assert.strictEqual(typeof opts.contractIndex, 'number', 'contractIndex');
                    for(const [field, value] of Object.entries(opts))
                        assert.strictEqual(unplain(value, field), null, field);
                    if(!off.includes(LEDGER[0])) assert.ok(opts.tokenInfo.TEST, 'the holder has a token');
                    if(name !== 'deploy') assert.ok(Object.keys(opts.contractStakeData.stakeByPubkeyTick).length, 'the contract has stakes');
                    assert.ok(opts.oracleData.prices['BTC-USD'] && opts.pollData.polls['30'] && opts.crossChainData.calls.ab);
                }
            });
        }
    }

    it('EXECUTE reduces wire and host-injected contract indexes to the same plain number', async function () {
        for(const contractIndex of ['5', 5, bignumber(5)]){
            const opts = await optsOf('execute', [], '0', { contractIndex });
            assert.strictEqual(opts.contractIndex, 5);
            assert.strictEqual(functionField(opts), null);
        }
    });

    it('keeps historical EXECUTE index types below native depth and normalizes from its height', async function () {
        const below = { network: 'mainnet', coin: 'BTC', blockIndex: 982271 };
        const active = { ...below, blockIndex: 982272 };
        const wireBelow = await optsOf('execute', [], '0', { ...below, contractIndex: '5' });
        const injectedBelow = await optsOf('execute', [], '0', { ...below, contractIndex: 5 });
        assert.strictEqual(wireBelow.contractIndex, '5');
        assert.deepStrictEqual(JSON.parse(JSON.stringify(injectedBelow.contractIndex)),
            { mathjs: 'BigNumber', value: '5' });
        for(const contractIndex of ['5', 5, bignumber(5)])
            assert.strictEqual((await optsOf('execute', [], '0', { ...active, contractIndex })).contractIndex, 5);
        for(const name of ['guard', 'deploy']){
            assert.strictEqual(typeof (await optsOf(name, [], '0', below)).contractIndex, 'number');
            assert.strictEqual(typeof (await optsOf(name, [], '0', active)).contractIndex, 'number');
        }
    });

    it('contract index normalization leaves request_id and call_id preimages unchanged', function () {
        const forms = ['5', 5, bignumber(5)];
        const request = forms.map(contractIndex => buildRequestIdPreimage({
            txHash: 'a'.repeat(64), rootActionIndex: 0, callPath: '1>2', contractIndex, emissionIndex: 3,
        }));
        const call = forms.map(contractIndex => buildCallIdPreimage({
            network: 'mainnet', sourceChain: 'BTC', targetChain: 'DOGE', txHash: 'a'.repeat(64),
            rootActionIndex: 0, callPath: '1>2', contractIndex, emissionIndex: 3,
        }));
        assert.strictEqual(new Set(request).size, 1);
        assert.strictEqual(new Set(call).size, 1);
    });

    it('token info keeps the bytes the VM worker has always received', async function () {
        const expected = tokenInfos();
        const opts = await optsOf('execute', [], '0');
        assert.strictEqual(JSON.stringify(opts.tokenInfo), JSON.stringify(expected));
        assert.deepStrictEqual(opts.tokenInfo.TEST.SUPPLY, { mathjs: 'BigNumber', value: '5.5' });
        assert.ok(Object.hasOwn(opts.tokenInfo, '__proto__'));
        assert.strictEqual(opts.tokenInfo.constructor.ALLOW_LIST, null);
        assert.ok(!('BLOCK_LIST' in opts.tokenInfo.constructor));
    });

    it('leaves the source value alone and passes an absent one through', function () {
        const source = tokenInfos();
        const supply = source.TEST.SUPPLY;
        vmPlainData(source);
        assert.strictEqual(source.TEST.SUPPLY, supply);
        assert.strictEqual(vmPlainData(null), null);
        assert.strictEqual(vmPlainData(undefined), undefined);
    });

    it('passes plain load options through both block and quote contract-load paths', async function () {
        const config = { NETWORK: 'mainnet', COIN: 'BTC', CHAIN: 'BTC' };
        const blockIndex = gateRegistry.get(CONTRACT_LOAD_BUDGET_GATE)['BTC:mainnet'];
        const data = { ACTION_INDEX: 61, BLOCK_INDEX: blockIndex, BLOCK_TIME: 1900000000 };
        const code = 'module.exports={run:function(){return 1}};';
        const blockVm = recordingVm();
        await checkDeployLoadBudget({ config, actions: { config, vm: blockVm } }, {
            data, code, error: null, heldVerdict: null,
        });
        const quoteVm = recordingVm();
        await quotedDeployLoadError({ config, dryRunVm: quoteVm }, code, blockIndex, data.BLOCK_TIME);

        for(const [name, opts] of [['block load', blockVm.seen[0]], ['quote load', quoteVm.seen[0]]]){
            assert.ok(opts, name + ' ran the VM once');
            assert.strictEqual(functionField(opts), null, name + ' function field');
            assert.strictEqual(typeof opts.contractIndex, 'number', name + ' contractIndex');
            for(const [field, value] of Object.entries(opts))
                assert.strictEqual(unplain(value, field), null, name + ' ' + field);
        }
    });

    it('the walked paths are the only callers of the VM', function () {
        const root = path.resolve(__dirname, '../../../src');
        const walked = Array.from(new Set(listSrcTreeFiles(root)
            .concat('actions/contract_load_budget.js'))).sort();
        const calls = (pattern) => walked.filter((file) => fs.readFileSync(path.join(root, file), 'utf8')
            .split('\n').some((line) => pattern.test(line) && !/^\s*(\/\/|\*)/.test(line)));
        assert.deepStrictEqual(calls(/\.execute\(/),
            ['actions/contract_load_budget.js', 'actions/deploy/constructor_run.js',
                'actions/execute/controller_guard.js', 'actions/execute/run_vm.js']);
        // The manifest reader takes the network, the address and the block height and time only.
        assert.deepStrictEqual(calls(/\.readManifest\(/), ['actions/deploy/manifest.js', 'actions/vote/binding_callback.js']);
    });
});
