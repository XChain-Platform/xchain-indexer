// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

/* Binds the static native-fee quote to the acceptance fee the handlers charge.
 *
 * The pre-VM protocol fee is charged or quoted at four independent sites: deploy.js,
 * deploy_chunk.js, execute.js, and actions.staticProtocolFee (which sizes the native output
 * a client must build). Computed separately, they agree by inspection only, and nothing fails if one gains a
 * term the others do not - the SDK would quote an output the handler then refuses.
 * The pre-flight drift gate cannot see this class at all: it compares list membership and
 * GAS_SCHEDULE values, never arithmetic.
 *
 * Two guards, because either alone is passable while the defect is live: the fixture parity
 * below proves the numbers agree today, and the source scan proves the arithmetic is still
 * single-sourced tomorrow.
 */

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');
const sinon  = require('sinon');
const registry = require('../../../src/consensus/gate_registry');
const { sourceGas } = require('xchain-vm/src/metering/source_price.js');
const { CODE, HASH, carrierChunk, buildHarness, assemblerData } =
    require('../actions/contract/deploy_deferred.test/helpers/harness.js');

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const Utility = require('../../../src/utility.js');
const Actions = require('../../../src/actions/index.js');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const EXECUTE_METER_ENV = 'XC_EXECUTE_NATIVE_METERED_GAS_REGTEST_ACTIVATION';
const CHUNK_GATE = 'deploy_chunk_group_activation.DEPLOY_CHUNK_GROUP_ACTIVATION';

async function assertChunkQuoteAcceptance(format){
    const original = registry.activeAt.bind(registry);
    const gate = sinon.stub(registry, 'activeAt');
    try {
        for(const active of [false, true]){
            gate.callsFake((key, ...args) => key === CHUNK_GATE ? active : original(key, ...args));
            for(const feeMode of ['native', 'xchain']){
                const h = buildHarness({ chunkRows: [carrierChunk({ action_index: 10 })],
                    balance: feeMode === 'native' ? '0' : '1000', ctorGas: 0 });
                const manifestRead = await h.ctx.vm.readManifest();
                h.ctx.vm.readManifest.resolves({ ...manifestRead, sourceGas: sourceGas(CODE) });
                h.ctx.vm.readManifest.resetHistory();
                const execution = await h.ctx.vm.execute();
                h.ctx.vm.execute.resolves({ ...execution, gasUsed: sourceGas(CODE) });
                h.ctx.vm.execute.resetHistory();
                const ctx = makeCtx(h.indexer.util);
                ctx.indexerDb.getDeployChunksForAssembly = h.db.getDeployChunksForAssembly;
                const params = [format, HASH, '100000', 'x'];
                const data = assemblerData({ FORMAT: Number(format) });
                const quote = await ctx.staticProtocolFee('DEPLOY', params, 100, data.SOURCE, feeMode);
                const expectedGas = 100000 + sourceGas(CODE) +
                    (active && feeMode === 'xchain' ? Buffer.byteLength(CODE) * 10 : 0);
                assert.strictEqual(quote.gasCost, expectedGas);
                if(feeMode === 'native'){
                    h.indexer.util.detectFeePaymentMode = () => 'native';
                    h.indexer.util.validateNativeCoinFee = async (tx, fees) => {
                        assert.strictEqual(String(fees.AMOUNT), String(quote.xchainFee));
                        return { valid: true, nativeCoinAmount: '0.001', nativeCoin: 'BTC', oracleRound: 7 };
                    };
                }
                await h.handler.parse(params, data, null);
                assert.strictEqual(data.STATUS, 'valid');
                assert.strictEqual(h.db.createContractExecution.firstCall.args[0].GAS_USED, quote.gasCost);
                const debits = h.ledgerWrites.flatMap(row => row.debits);
                if(feeMode === 'native') assert.deepStrictEqual(debits, []);
                else assert.strictEqual(String(debits[0][1]), String(quote.xchainFee));
                if(active && feeMode === 'xchain'){
                    assert.strictEqual(h.db.getDeployChunksForAssembly.firstCall.args[0], data.SOURCE);
                    assert.strictEqual(h.db.getDeployChunksForAssembly.firstCall.args[1], HASH);
                }
            }
        }
    } finally {
        gate.restore();
    }
}

// Same schedule shape the feeQuote suite uses, so a value pinned in one reads in the other.
const SCHEDULE = { VM_EXECUTE_BASE: 1000, VM_DEPLOY_BASE: 100000, VM_DEPLOY_PER_BYTE: 10 };

function makeUtil(){
    let util = new Utility();
    util.config['GAS_PRICE']    = '0.00001';
    util.config['GAS_SCHEDULE'] = Object.assign({}, util.config['GAS_SCHEDULE'] || {}, SCHEDULE);
    return util;
}

// The static-quote path uses an isolated load probe for DEPLOY and reads the schedule,
// format version, decoded source, and GAS token row for the price comparison.
function makeCtx(util, { base64CodeEra = true } = {}){
    let db = { suppressIndexIdCreation: false, getTokenInfo: async () => ({ TICK_ID: 1 }) };
    db.apiView = () => db;
    return {
        config:                 util.config,
        util:                   util,
        indexerDb:              db,
        vm:                     { execute: sinon.stub().rejects(new Error('block VM used by quote')) },
        dryRunVm:               { execute: sinon.stub().resolves({
            success: true, gasUsed: 1, returnValue: '{}',
            stateChanges: [], stateDeletes: [], emittedActions: [],
        }) },
        protocolChanges:        { isEnabled: async (n) => (n === 'DEPLOY_BASE64_CODE' ? base64CodeEra : true) },
        gasTokenPresent:       Actions.prototype.gasTokenPresent,
        decodeDeployCodeBytes: Actions.prototype.decodeDeployCodeBytes,
        staticProtocolFee:     Actions.prototype.staticProtocolFee
    };
}
function feeFixtures(){






    const CODE     = 'x';                                          // 1 byte of source
    const CODE_B64 = Buffer.from(CODE, 'utf8').toString('base64');
    const CARRIER  = 'QUJD';                                       // 4 carried base64 chars
    return [

        {
            what:    'EXECUTE (execute.js)',
            action:  'EXECUTE',
            params:  ['0', 'contract1', 'method', 'arg'],
            handler: (u) => u.vmGasCost(SCHEDULE, 'EXECUTE', 0),
            expect:  1000
        },
        {
            what:    'DEPLOY v0 inline (deploy.js, isChunked=false)',
            action:  'DEPLOY',
            params:  ['0', CODE_B64, '500000', ''],
            handler: (u) => u.vmGasCost(SCHEDULE, 'DEPLOY_INLINE', Buffer.byteLength(CODE, 'utf8')) + sourceGas(CODE),
            expect:  100011
        },
        {
            what:    'DEPLOY v1 inline (deploy.js, isChunked=false)',
            action:  'DEPLOY',
            params:  ['1', CODE_B64, '500000', ''],
            handler: (u) => u.vmGasCost(SCHEDULE, 'DEPLOY_INLINE', Buffer.byteLength(CODE, 'utf8')) + sourceGas(CODE),
            expect:  100011
        },
        {
            what:    'DEPLOY v2 chunked assembly (deploy.js, isChunked=true)',
            action:  'DEPLOY',
            params:  ['2', 'a'.repeat(64), '500000', ''],
            handler: (u) => u.vmGasCost(SCHEDULE, 'DEPLOY_CHUNKED', 0),
            expect:  100000
        },
        {
            what:    'DEPLOY v3 chunked assembly (deploy.js, isChunked=true)',
            action:  'DEPLOY',
            params:  ['3', 'a'.repeat(64), '500000', ''],
            handler: (u) => u.vmGasCost(SCHEDULE, 'DEPLOY_CHUNKED', 0),
            expect:  100000
        },
        {
            what:    'DEPLOY v4 carrier (deploy_chunk.js)',
            action:  'DEPLOY',
            params:  ['4', 'a'.repeat(64), '0', '2', CARRIER],
            handler: (u) => u.vmGasCost(SCHEDULE, 'DEPLOY_CARRIER', Buffer.byteLength(CARRIER, 'utf8')),
            expect:  40
        }
    ];
}
const SITES = [
    path.join('actions', 'index.js'),
    path.join('actions', 'deploy', 'index.js'),
    path.join('actions', 'deploy', 'deploy_chunk.js'),
    path.join('actions', 'execute', 'index.js')
];
const GAS_KEY = /VM_DEPLOY_BASE|VM_DEPLOY_PER_BYTE|VM_EXECUTE_BASE/;
function stripComments(src){
    return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}
describe('static fee quote <-> handler acceptance fee parity @regression @tier1', function () {
    describe('util.vmGasCost() is the one arithmetic', function () {
        const util = makeUtil();
        it('prices each VM gas family off the schedule', function () {
            assert.strictEqual(util.vmGasCost(SCHEDULE, 'EXECUTE', 0), 1000);
            assert.strictEqual(util.vmGasCost(SCHEDULE, 'DEPLOY_INLINE', 1), 100010);
            assert.strictEqual(util.vmGasCost(SCHEDULE, 'DEPLOY_INLINE', 0), 100000);
            assert.strictEqual(util.vmGasCost(SCHEDULE, 'DEPLOY_CHUNKED', 999), 100000,
                'chunked charges base only; its v4 carriers already paid per-byte');
            assert.strictEqual(util.vmGasCost(SCHEDULE, 'DEPLOY_CARRIER', 4), 40);
        });
        it('returns null for an unknown family rather than a free action', function () {
            assert.strictEqual(util.vmGasCost(SCHEDULE, 'NOT_A_FAMILY', 1), null);
        });
        it('never substitutes a default for a missing schedule key', function () {
            // A silent 0 here would price a VM action at nothing. Callers guard on the
            // non-finite result instead (staticProtocolFee returns null, no quote).
            assert.ok(!Number.isFinite(Number(util.vmGasCost({}, 'EXECUTE', 0))));
            assert.ok(!Number.isFinite(Number(util.vmGasCost({}, 'DEPLOY_INLINE', 1))));
            assert.ok(!Number.isFinite(Number(util.vmGasCost({}, 'DEPLOY_CHUNKED', 0))));
            assert.ok(!Number.isFinite(Number(util.vmGasCost({}, 'DEPLOY_CARRIER', 4))));
        });
    });
});
describe('static fee quote <-> handler acceptance fee parity @regression @tier1', function () {
    describe('the quote reproduces the handler fee from identical fixtures', function () {
        // Each row: the quote input, and the acceptance-side call the named handler makes for
        // that same transaction. The handler expression is the one the handler now runs
        // (this.util.vmGasCost(schedule, <family>, <bytes>)), so the row is a real comparison
        // of the two paths, not a formula copied out of either.
        const FIXTURES = feeFixtures();

        for(const f of FIXTURES){
            it('quote == acceptance fee for ' + f.what, async function () {
                if(f.action === 'DEPLOY' && ['2', '3'].includes(f.params[0]))
                    return assertChunkQuoteAcceptance(f.params[0]);
                let util  = makeUtil();
                let ctx   = makeCtx(util);
                const before = process.env[EXECUTE_METER_ENV];
                if(f.action === 'EXECUTE') delete process.env[EXECUTE_METER_ENV];
                let quote;
                try {
                    quote = await ctx.staticProtocolFee.call(ctx, f.action, f.params, 100);
                } finally {
                    if(f.action === 'EXECUTE'){
                        if(before === undefined) delete process.env[EXECUTE_METER_ENV];
                        else process.env[EXECUTE_METER_ENV] = before;
                    }
                }
                assert.ok(quote && !quote.error, 'expected a sized quote, got ' + JSON.stringify(quote));
                assert.strictEqual(quote.gasCost, f.handler(util),
                    'the quoted gas cost must equal what the handler would charge');
                // Pinned as a literal too: an extraction that broke BOTH sides identically
                // would satisfy the equality above and still mis-price the network.
                assert.strictEqual(quote.gasCost, f.expect);
                // bcmul yields a bignumber object, so compare the rendered value, not the handle.
                assert.strictEqual(String(quote.xchainFee),
                    String(util.bcmul(f.handler(util), util.config['GAS_PRICE'], 8)));
            });
        }
    });
});
describe('static fee quote <-> handler acceptance fee parity @regression @tier1', function () {
    describe('the quote reproduces the handler fee from identical fixtures', function () {

        it('the pre-activation hex era bills the same byte count', async function () {
            const CODE_B64 = Buffer.from('x', 'utf8').toString('base64');
            let util  = makeUtil();
            let ctx   = makeCtx(util, { base64CodeEra: false });
            let quote = await ctx.staticProtocolFee.call(ctx, 'DEPLOY', ['0', '78', '500000', ''], 100);
            assert.strictEqual(quote.gasCost, util.vmGasCost(SCHEDULE, 'DEPLOY_INLINE', 1) + sourceGas('x'),
                "hex '78' is the same 1 byte of source the handler would measure");
        });
    });
});



describe('static fee quote <-> handler acceptance fee parity @regression @tier1', function () {
    /* The re-duplication guard, which is the half that survives this commit.
     *
     * Parity fixtures prove the numbers agree today; they say nothing about a future edit that
     * re-inlines the arithmetic into one handler. Charging the VM fee is a per-file property
     * here, so scan the four files: a raw VM_ gas key outside util.vmGasCost means the
     * arithmetic split again and the quote can silently under-size the required output.
     */
    describe('no site recomputes the VM gas arithmetic', function () {
        for(const site of SITES){
            it(site + ' reads no gas-schedule key outside util.vmGasCost', function () {
                const code = stripComments(fs.readFileSync(path.join(SRC, site), 'utf8'));
                const hits = code.split('\n').filter((l) => GAS_KEY.test(l));
                assert.deepStrictEqual(hits, [],
                    site + ' prices VM gas itself again:\n  ' + hits.join('\n  ')
                    + '\n  Route it through this.util.vmGasCost so the static quote moves with it.');
            });
        }
    });
});
