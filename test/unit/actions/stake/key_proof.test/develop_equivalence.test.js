'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sinon = require('sinon');

const { createMockIndexer, createTokenInfo } = require('../../../../fixtures/mocks.js');
const { KEY_PROOF_GATE } = require('../../../../../src/consensus/key_proof/index.js');
const { stubActiveAt } = require('../../../../helpers/gate_modules.js');
const {
    SOURCE, makeActionsCtx, makeData,
} = require('../stake.test/helpers/stake_harness.js');
const {
    addDelegateStubs, delegateData,
} = require('../delegate.test/helpers/delegate_harness.js');

const ROOT = path.resolve(__dirname, '../../../../../');
const EDITED_STAKE = require('../../../../../src/actions/stake/index.js');
const EDITED_DELEGATE = require('../../../../../src/actions/delegate/index.js');
const PROOF = 'b'.repeat(128);
const BASELINE_FIXTURE_ROOT = path.join(ROOT, 'test/fixtures/develop_stake_handlers');
const BASELINE_HANDLER_FILES = [
    'src/actions/stake/index.js',
    'src/actions/stake/capability_stake.js',
    'src/actions/stake/contract_stake.js',
    'src/actions/delegate/index.js',
    'src/actions/delegate/validate.js',
    'src/actions/delegate/settle.js',
];

function copySourceWithoutHandlers(destination) {
    const source = path.join(ROOT, 'src');
    const excluded = [
        path.join(source, 'actions', 'stake'),
        path.join(source, 'actions', 'delegate'),
    ];
    fs.cpSync(source, destination, {
        recursive: true,
        filter: (entry) => !excluded.some((dir) => entry === dir || entry.startsWith(dir + path.sep)),
    });
}

function loadHeadHandlers() {
    const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xchain-key-proof-head-'));
    copySourceWithoutHandlers(path.join(temporaryRoot, 'src'));
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(temporaryRoot, 'node_modules'), 'dir');
    for(const relativePath of BASELINE_HANDLER_FILES) {
        const destination = path.join(temporaryRoot, relativePath);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(path.join(BASELINE_FIXTURE_ROOT, relativePath), destination,
            fs.constants.COPYFILE_EXCL);
    }
    return {
        Stake: require(path.join(temporaryRoot, 'src/actions/stake/index.js')),
        Delegate: require(path.join(temporaryRoot, 'src/actions/delegate/index.js')),
    };
}

function setupStake(Handler) {
    const indexer = createMockIndexer();
    indexer.config.NETWORK = 'mainnet';
    indexer.indexerDb.createStake = sinon.stub().resolves();
    indexer.indexerDb.getActiveStakeByPubkey = sinon.stub().resolves(null);
    indexer.indexerDb.getDelegationByPubkey = sinon.stub().resolves(null);
    indexer.indexerDb.createContractStake = sinon.stub().resolves();
    indexer.indexerDb.getContractStakeOwner = sinon.stub().resolves(null);
    indexer.indexerDb.getStatusId = sinon.stub().resolves(1);
    indexer.indexerDb.getPubkeyId = sinon.stub().resolves(null);
    indexer.indexerDb.isSigningPubkeyUsedByContractDelegation = sinon.stub().resolves(false);
    indexer.indexerDb.getContract = sinon.stub().resolves({ status_id: 1, cooldown_blocks: 10 });
    indexer.indexerDb.getStatusString = sinon.stub().resolves('valid');
    indexer.indexerDb.isActionAllowed.resolves(true);
    indexer.indexerDb.getAddressId.resolves(42);
    const gasToken = createTokenInfo({ TICK: 'XCHAIN', TICK_ID: 1, DECIMALS: 8 });
    indexer.indexerDb.getTokenInfo.resolves(gasToken);
    indexer.indexerDb.getAddressBalances.resolves({ 1: '10000.00000000' });
    indexer.util.resetLists();
    const actions = makeActionsCtx(indexer);
    // The baseline handlers predate the account-controller stake guard, whose gate mainnet leaves unarmed.
    actions.protocolChanges.isEnabled = sinon.stub().callsFake(async (name) => name !== 'ADDRESS_CONTROLLER_FULL_CONTROL');
    return { indexer, handler: new Handler(actions) };
}

function setupDelegate(Handler) {
    const indexer = createMockIndexer();
    indexer.config.NETWORK = 'mainnet';
    addDelegateStubs(indexer.indexerDb);
    indexer.indexerDb.isActionAllowed.resolves(true);
    indexer.indexerDb.getAddressId.resolves(1);
    indexer.indexerDb.getTickerId.resolves(2);
    indexer.indexerDb.doQuery.resolves([{ 1: 1 }]);
    indexer.util.resetLists();
    const actions = {
        config: indexer.config,
        util: indexer.util,
        mapper: indexer.mapper,
        decoderDb: indexer.decoderDb,
        indexerDb: indexer.indexerDb,
        protocolChanges: {
            isDefined: sinon.stub().returns(true),
            isEnabled: sinon.stub().resolves(true),
        },
    };
    return { indexer, handler: new Handler(actions) };
}

function normalize(value) {
    if(value === undefined) return '<undefined>';
    if(value === null || typeof value !== 'object') return value;
    if(Buffer.isBuffer(value)) return { buffer: value.toString('hex') };
    if(Array.isArray(value)) return value.map(normalize);
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalize(value[key])]));
}

function databaseCalls(db) {
    const seen = new Set();
    const calls = [];
    for(const name of Object.keys(db).sort()) {
        const method = db[name];
        if(typeof method !== 'function' || typeof method.getCalls !== 'function' || seen.has(method)) continue;
        seen.add(method);
        for(const call of method.getCalls()){
            let args = normalize(call.args);
            if(name === 'getTokenInfo' && args.length > 0 &&
               JSON.stringify(args[args.length - 1]) === JSON.stringify({ supply: false }))
                args = args.slice(0, -1);
            calls.push({ name, callId: call.callId, args });
        }
    }
    return calls.sort((a, b) => a.callId - b.callId)
        .map(({ name, args }) => ({ name, args }));
}

const CASES = [
    { label: 'STAKE v1', action: 'STAKE', version: 1, params: ['1', '10.00000000', 'a'.repeat(64)],
        storedBy: 'createStake' },
    { label: 'STAKE v3', action: 'STAKE', version: 3,
        params: ['3', '10.00000000', 'a'.repeat(64), '5', 'XCHAIN'], storedBy: 'createContractStake' },
    { label: 'DELEGATE v0', action: 'DELEGATE', version: 0, params: ['0', 'a'.repeat(64)],
        storedBy: 'createDelegation' },
    { label: 'DELEGATE v1', action: 'DELEGATE', version: 1,
        params: ['1', 'a'.repeat(64), '5', 'TEST'], storedBy: 'createContractDelegation' },
];

async function runCase(Handler, testCase, withProof) {
    const setup = testCase.action === 'STAKE' ? setupStake(Handler) : setupDelegate(Handler);
    const data = testCase.action === 'STAKE'
        ? makeData({ FORMAT: testCase.version })
        : delegateData({ FORMAT: testCase.version });
    const params = testCase.params.concat(withProof ? [PROOF] : []);
    await setup.handler.parse(params, data, null);
    const write = setup.indexer.indexerDb[testCase.storedBy];
    return {
        status: data.STATUS,
        data: normalize(data),
        stored: write.called ? normalize(write.firstCall.args[0]) : null,
        dbCalls: databaseCalls(setup.indexer.indexerDb),
    };
}

function assertEquivalent(actual, expected, label) {
    assert.strictEqual(actual.status, expected.status, label + ' status');
    assert.deepStrictEqual(actual.stored, expected.stored, label + ' stored data');
    assert.deepStrictEqual(actual.data, expected.data, label + ' final data');
    assert.deepStrictEqual(actual.dbCalls, expected.dbCalls, label + ' DB calls');
}

describe('KEY_PROOF unarmed develop equivalence @regression @tier1', function () {
    const head = loadHeadHandlers();

    afterEach(function () { sinon.restore(); });

    for(const testCase of CASES) {
        for(const withProof of [false, true]) {
            const suffix = withProof ? 'with a trailing KEY_PROOF' : 'with no trailing field';
            it(testCase.label + ' matches the HEAD handler ' + suffix, async function () {
                stubActiveAt(sinon, KEY_PROOF_GATE, false);
                const HeadHandler = testCase.action === 'STAKE' ? head.Stake : head.Delegate;
                const EditedHandler = testCase.action === 'STAKE' ? EDITED_STAKE : EDITED_DELEGATE;
                const expected = await runCase(HeadHandler, testCase, withProof);
                const actual = await runCase(EditedHandler, testCase, withProof);
                assert.strictEqual(expected.status, 'valid');
                assert.ok(expected.stored, testCase.label + ' HEAD handler stores a row');
                assertEquivalent(actual, expected, testCase.label + ' ' + suffix);
            });
        }
    }
});
