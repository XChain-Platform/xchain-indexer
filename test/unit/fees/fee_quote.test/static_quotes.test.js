// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// test/unit/fees/fee_quote.test/static_quotes.test.js
//
// The static (no-VM) quotes computeFeeQuote() gives DEPLOY and EXECUTE, sized from
// the gas schedule without ever entering the VM.

const assert = require('assert');
const sinon = require('sinon');
const registry = require('../../../../src/consensus/gate_registry');
const { HASH, carrierChunk } = require('../../actions/contract/deploy_deferred.test/helpers/harness.js');

// Utility loads coin config in its constructor from these env vars.
process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const { makeUtil, makeDb, makeCtx, FEE_DEST, PLACEHOLDER, BTC_PRICES } = require('./helpers/quote_ctx.js');

const LTC_PRICES = { 'XCHAIN/USD': '1.00000000', 'LTC/USD': '100.00000000' };
const CODE_B64   = Buffer.from('x', 'utf8').toString('base64');
const EXECUTE_METER_ENV = 'XC_EXECUTE_NATIVE_METERED_GAS_REGTEST_ACTIVATION';

// Runs `fn` with the native-metered EXECUTE gate armed from block 0, restoring the env after.
async function withMeterArmed(fn){
    const before = process.env[EXECUTE_METER_ENV];
    process.env[EXECUTE_METER_ENV] = '0';
    try {
        return await fn();
    } finally {
        if(before === undefined) delete process.env[EXECUTE_METER_ENV];
        else process.env[EXECUTE_METER_ENV] = before;
    }
}

// DEPLOY/EXECUTE stage their protocol fee from the gas schedule BEFORE entering
// the VM, and that pre-VM number is what validateNativeCoinFee judges the native output
// against. So they get a payable, verdict-free quote instead of the old `supported:false`
// + "pay the fee in XCHAIN", which was unfollowable on LTC/DOGE (no XCHAIN fee lane) and
// left both actions composable but unpayable.
//
// 1 code byte plus 1 source gas => 100000 + 10 + 1 = 100011 gas at 0.00001 =
// 1.00011000 XCHAIN; at XCHAIN $1 / LTC $100 that is 0.01000110 LTC (1000110 sats).

describe('native coin fee quote @regression @tier1', function () {
    describe('computeFeeQuote() [dry-run-backed default]', function () {
        describe('static (no-VM) quotes for DEPLOY/EXECUTE @regression', function () {
            it('DEPLOY v0 inline: payable fee, no verdict, engine never invoked', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx, calls } = makeCtx(util, makeDb({ prices: LTC_PRICES }));
                let q = await ctx.computeFeeQuote.call(ctx, { action: 'DEPLOY', params: ['0', CODE_B64, '500000', ''], source: 'src' });
                assert.strictEqual(calls.dryRuns, 0, 'the VM engine must never run on the public path');
                assert.strictEqual(q.supported, true);
                assert.strictEqual(q.staticQuote, true);
                assert.strictEqual(q.validated, false);
                assert.strictEqual(q.valid, null, 'a sized fee is not a validity verdict');
                assert.strictEqual(q.gasCost, 100011);
                assert.strictEqual(q.sourceGas, 1);
                assert.strictEqual(q.xchainFee, '1.00011000');
                assert.strictEqual(q.requiredFeeNative, '0.01000110');
                assert.strictEqual(q.requiredFeeSats, 1000110);
                assert.strictEqual(q.feeDestination, FEE_DEST);
                assert.ok(/NOT pre-judged/.test(q.note), q.note);
            });

            it('EXECUTE before activation: VM_EXECUTE_BASE only', async function () {
                const before = process.env[EXECUTE_METER_ENV];
                delete process.env[EXECUTE_METER_ENV];
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx, calls } = makeCtx(util, makeDb({ prices: LTC_PRICES }));
                let q;
                try {
                    q = await ctx.computeFeeQuote.call(ctx, { action: 'EXECUTE', params: ['0', 'contract1', 'method', 'arg'], source: 'src' });
                } finally {
                    if(before === undefined) delete process.env[EXECUTE_METER_ENV];
                    else process.env[EXECUTE_METER_ENV] = before;
                }
                assert.strictEqual(calls.dryRuns, 0);
                assert.strictEqual(q.supported, true);
                assert.strictEqual(q.valid, null);
                assert.strictEqual(q.gasCost, 1000);
                assert.strictEqual(q.xchainFee, '0.01000000');
                assert.strictEqual(q.requiredFeeSats, 10000);

                let absent = makeCtx(util, makeDb({ prices: LTC_PRICES, gasToken: null }));
                let free = await absent.ctx.computeFeeQuote.call(absent.ctx,
                    { action: 'EXECUTE', params: ['0', 'contract1', 'method'], source: 'src' });
                assert.strictEqual(free.gasTokenAbsent, undefined);
                assert.strictEqual(free.requiredFeeSats, q.requiredFeeSats);
                assert.strictEqual(free.valid, null);

                const fault = new Error('token read failed');
                let brokenDb = makeDb({ prices: LTC_PRICES, tokenError: fault });
                brokenDb.suppressIndexIdCreation = 'prior';
                let broken = makeCtx(util, brokenDb);
                await assert.rejects(() => broken.ctx.computeFeeQuote.call(broken.ctx,
                    { action: 'EXECUTE', params: ['0', 'contract1', 'method'], source: 'src' }),
                /token read failed/);
                assert.strictEqual(brokenDb.suppressIndexIdCreation, 'prior');
            });

            it('EXECUTE after activation: quotes dry-run gas plus the safety margin', async function () {
                const before = process.env[EXECUTE_METER_ENV];
                process.env[EXECUTE_METER_ENV] = '0';
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx, calls } = makeCtx(util, makeDb({ prices: LTC_PRICES }),
                    { dryRun: { xchainFee: '0.50000000' } });
                let q;
                try {
                    q = await ctx.computeFeeQuote.call(ctx,
                        { action: 'EXECUTE', params: ['0', 'contract1', 'method'], source: 'src' }, true);
                } finally {
                    if(before === undefined) delete process.env[EXECUTE_METER_ENV];
                    else process.env[EXECUTE_METER_ENV] = before;
                }
                assert.strictEqual(calls.dryRuns, 1);
                assert.strictEqual(q.estimatedGasCost, 50000);
                assert.strictEqual(q.gasSafetyMarginPercent, 20);
                assert.strictEqual(q.gasCost, 60000);
                assert.strictEqual(q.xchainFee, '0.60000000');
                assert.strictEqual(q.requiredFeeNative, '0.00600000');
                assert.strictEqual(q.requiredFeeSats, 600000);

                let absent = makeCtx(util, makeDb({ prices: LTC_PRICES, gasToken: null }),
                    { dryRun: { xchainFee: '0.50000000' } });
                let free;
                process.env[EXECUTE_METER_ENV] = '0';
                try {
                    free = await absent.ctx.computeFeeQuote.call(absent.ctx,
                        { action: 'EXECUTE', params: ['0', 'contract1', 'method'], source: 'src' }, true);
                } finally {
                    if(before === undefined) delete process.env[EXECUTE_METER_ENV];
                    else process.env[EXECUTE_METER_ENV] = before;
                }
                assert.strictEqual(free.gasTokenAbsent, undefined);
                assert.strictEqual(free.requiredFeeSats, q.requiredFeeSats);
            });

            it('EXECUTE after activation: refuses to quote when the dry run is unavailable', async function () {
                const before = process.env[EXECUTE_METER_ENV];
                process.env[EXECUTE_METER_ENV] = '0';
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx, calls } = makeCtx(util, makeDb({ prices: LTC_PRICES }),
                    { dryRun: { throws: true } });
                let q;
                try {
                    q = await ctx.computeFeeQuote.call(ctx,
                        { action: 'EXECUTE', params: ['0', 'contract1', 'method'], source: 'src' }, true);
                } finally {
                    if(before === undefined) delete process.env[EXECUTE_METER_ENV];
                    else process.env[EXECUTE_METER_ENV] = before;
                }
                assert.strictEqual(calls.dryRuns, 1);
                assert.strictEqual(q.valid, null);
                assert.strictEqual(q.validated, false);
                assert.strictEqual(q.noVerdict, true);
                assert.strictEqual(q.retryable, true);
                assert.strictEqual(q.requiredFeeSats, undefined, 'a metered EXECUTE without a gas estimate must not quote a payable amount');
                assert.strictEqual(q.requiredFeeSatsExact, undefined);
            });

            it('EXECUTE after activation on the public feequote: refuses with no amount and never dry-runs', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx, calls } = makeCtx(util, makeDb({ prices: LTC_PRICES }),
                    { dryRun: { xchainFee: '0.50000000' } });
                let q = await withMeterArmed(() => ctx.computeFeeQuote.call(ctx,
                    { action: 'EXECUTE', params: ['0', 'contract1', 'method'], source: 'src' }, false));
                assert.strictEqual(calls.dryRuns, 0, 'the keyless quote must never run caller-chosen VM code');
                assert.strictEqual(q.supported, false);
                assert.strictEqual(q.denied, true);
                assert.strictEqual(q.valid, false);
                assert.match(q.error, /\/<coin>\/api\/feequoteexact/);
                assert.match(q.error, /API-key-gated feequoteexact/);
                assert.strictEqual(q.requiredFeeSats, undefined, 'a base-only amount would underfund a metered EXECUTE');
                assert.strictEqual(q.xchainFee, undefined);
                assert.strictEqual(q.gasCost, undefined);
            });

            it('EXECUTE after activation with exact omitted: refuses with no amount and never dry-runs', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx, calls } = makeCtx(util, makeDb({ prices: LTC_PRICES }),
                    { dryRun: { xchainFee: '0.50000000' } });
                let q = await withMeterArmed(() => ctx.computeFeeQuote.call(ctx,
                    { action: 'EXECUTE', params: ['0', 'contract1', 'method'], source: 'src' }));
                assert.strictEqual(calls.dryRuns, 0, 'an omitted exact flag must never run caller-chosen VM code');
                assert.strictEqual(q.supported, false);
                assert.strictEqual(q.denied, true);
                assert.strictEqual(q.valid, false);
                assert.match(q.error, /\/<coin>\/api\/feequoteexact/);
                assert.strictEqual(q.requiredFeeSats, undefined);
            });

            it('EXECUTE after activation on feequoteexact: still prices from the dry run', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx, calls } = makeCtx(util, makeDb({ prices: LTC_PRICES }),
                    { dryRun: { xchainFee: '0.50000000' } });
                let q = await withMeterArmed(() => ctx.computeFeeQuote.call(ctx,
                    { action: 'EXECUTE', params: ['0', 'contract1', 'method'], source: 'src' }, true));
                assert.strictEqual(calls.dryRuns, 1);
                assert.strictEqual(calls.dryRunArgs.label, 'feequoteexact EXECUTE');
                assert.strictEqual(q.gasCost, 60000);
                assert.strictEqual(q.requiredFeeSats, 600000);
            });

            it('staticProtocolFee: EXECUTE is base-priced before activation and unpriceable after it', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx } = makeCtx(util, makeDb({ prices: LTC_PRICES }));
                const before = process.env[EXECUTE_METER_ENV];
                delete process.env[EXECUTE_METER_ENV];
                let legacy;
                try {
                    legacy = await ctx.staticProtocolFee.call(ctx, 'EXECUTE', ['0', 'contract1', 'method'], 100);
                } finally {
                    if(before !== undefined) process.env[EXECUTE_METER_ENV] = before;
                }
                assert.strictEqual(legacy.gasCost, 1000);
                let metered = await withMeterArmed(() =>
                    ctx.staticProtocolFee.call(ctx, 'EXECUTE', ['0', 'contract1', 'method'], 100));
                assert.strictEqual(metered, null, 'a base-only price is an underfunded metered EXECUTE');
            });

            it('DEPLOY v2/v3 chunked: base and source only, the v4 carriers already paid per-byte', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                const original = registry.activeAt.bind(registry);
                const gate = sinon.stub(registry, 'activeAt');
                try {
                    for(const active of [false, true]){
                        gate.callsFake((key, ...args) => key === 'deploy_chunk_group_activation.DEPLOY_CHUNK_GROUP_ACTIVATION'
                            ? active : original(key, ...args));
                        for(const version of ['2', '3']){
                            const db = makeDb({ prices: LTC_PRICES });
                            db.getDeployChunksForAssembly = sinon.stub().resolves([carrierChunk({ action_index: 10 })]);
                            const { ctx } = makeCtx(util, db);
                            const price = sinon.spy(ctx, 'staticProtocolFee');
                            const q = await ctx.computeFeeQuote({ action: 'DEPLOY', params: [version, HASH, '500000', ''], source: 'src' });
                            assert.strictEqual(q.gasCost, 100002, 'native v' + version + ' charges no per-byte component');
                            assert.strictEqual(q.xchainGasCost, active ? 100582 : undefined,
                                'XCHAIN v' + version + ' includes assembled bytes after activation');
                            assert.strictEqual(q.sourceGas, 2);
                            assert.strictEqual(q.nativeFeeXchain, active ? '1.00002000' : undefined);
                            assert.strictEqual(q.xchainFee, active ? '1.00582000' : '1.00002000');
                            assert.strictEqual(price.firstCall.args[3], 'src');
                            assert.strictEqual(price.firstCall.args[4], 'native');
                            assert.strictEqual(db.getDeployChunksForAssembly.callCount, 1);
                        }
                    }
                } finally {
                    gate.restore();
                }
                let absent = makeCtx(util, makeDb({ prices: LTC_PRICES, gasToken: null }));
                let free = await absent.ctx.computeFeeQuote.call(absent.ctx,
                    { action: 'DEPLOY', params: ['2', 'a'.repeat(64), '500000', ''], source: 'src' });
                assert.strictEqual(free.gasTokenAbsent, undefined);
                assert.strictEqual(free.requiredFeeSats, 1000000);
            });

            it('activated chunk quotes without a source refuse both GAS and native pricing', async function () {
                const original = registry.activeAt.bind(registry);
                const gate = sinon.stub(registry, 'activeAt').callsFake((key, ...args) =>
                    key === 'deploy_chunk_group_activation.DEPLOY_CHUNK_GROUP_ACTIVATION' ? true : original(key, ...args));
                try {
                    const { ctx, calls } = makeCtx(makeUtil('LTC', FEE_DEST), makeDb({ prices: LTC_PRICES }));
                    const params = ['2', HASH, '500000', ''];
                    assert.strictEqual(await ctx.staticProtocolFee('DEPLOY', params, 100), null);
                    const quote = await ctx.computeFeeQuote({ action: 'DEPLOY', params });
                    assert.strictEqual(quote.gasCost, undefined);
                    assert.strictEqual(quote.xchainFee, undefined);
                    assert.strictEqual(quote.supported, false);
                    assert.strictEqual(quote.denied, true);
                    assert.strictEqual(calls.dryRuns, 0);
                } finally {
                    gate.restore();
                }
            });
        });
    });
});

describe('native coin fee quote @regression @tier1', function () {
    describe('computeFeeQuote() [dry-run-backed default]', function () {
        describe('static (no-VM) quotes for DEPLOY/EXECUTE @regression', function () {
            it('DEPLOY v4 carrier: per-byte on the base64 slice as carried', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx } = makeCtx(util, makeDb({ prices: LTC_PRICES }));
                let q = await ctx.computeFeeQuote.call(ctx, { action: 'DEPLOY', params: ['4', 'a'.repeat(64), '0', '2', 'QUJD'], source: 'src' });
                assert.strictEqual(q.gasCost, 40, '4 carried base64 chars * VM_DEPLOY_PER_BYTE');
                assert.strictEqual(q.xchainFee, '0.00040000');
            });

            it('pre-activation hex era decodes as hex (byte count must match the handler)', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx } = makeCtx(util, makeDb({ prices: LTC_PRICES }), { base64CodeEra: false });
                let q = await ctx.computeFeeQuote.call(ctx, { action: 'DEPLOY', params: ['0', '78', '500000', ''], source: 'src' });
                assert.strictEqual(q.gasCost, 100011, "hex '78' is the same 1 byte plus its source price");
            });

            it('non-canonical CODE_ENCODING rejects with the handler string, no fee sizing', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx } = makeCtx(util, makeDb({ prices: LTC_PRICES }));
                let q = await ctx.computeFeeQuote.call(ctx, { action: 'DEPLOY', params: ['0', 'not!base64', '500000', ''], source: 'src' });
                assert.strictEqual(q.valid, false, 'a doomed input must not be quoted a payable fee');
                assert.strictEqual(q.error, 'invalid: CODE_ENCODING (base64 decode failed)');
                assert.strictEqual(q.requiredFeeSats, undefined);
            });

            it('missing CODE_ENCODING and unknown VERSION reject before pricing', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                let cases = [
                    { params: ['0', '', '500000', ''],   error: 'invalid: CODE_ENCODING (required)' },
                    { params: ['9', CODE_B64, '500000'], error: 'invalid: VERSION (unknown)' }
                ];
                for(let c of cases){
                    let { ctx } = makeCtx(util, makeDb({ prices: LTC_PRICES }));
                    let q = await ctx.computeFeeQuote.call(ctx, { action: 'DEPLOY', params: c.params, source: 'src' });
                    assert.strictEqual(q.valid, false);
                    assert.strictEqual(q.error, c.error);
                }
            });
        });
    });
});

describe('native coin fee quote @regression @tier1', function () {
    describe('computeFeeQuote() [dry-run-backed default]', function () {
        describe('static (no-VM) quotes for DEPLOY/EXECUTE @regression', function () {
            it('a caller-supplied output below the band is still a hard reject', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx } = makeCtx(util, makeDb({ prices: LTC_PRICES }));
                let q = await ctx.computeFeeQuote.call(ctx,
                    { action: 'DEPLOY', params: ['0', CODE_B64, '500000', ''], source: 'src', feeOutputSats: 900000 });
                assert.strictEqual(q.valid, false, 'an under-min output is computed, not assumed');
                assert.ok(/too small/.test(q.error), q.error);
                // At the band minimum it is payable again (and still verdict-free).
                let ok = makeCtx(util, makeDb({ prices: LTC_PRICES }));
                let q2 = await ok.ctx.computeFeeQuote.call(ok.ctx,
                    { action: 'DEPLOY', params: ['0', CODE_B64, '500000', ''], source: 'src', feeOutputSats: 950200 });
                assert.strictEqual(q2.valid, null);
            });

            it('an unpriceable oracle keeps the quote invalid (never a payable-looking answer)', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx } = makeCtx(util, makeDb({ prices: { 'XCHAIN/USD': '1.00000000' } }));
                let q = await ctx.computeFeeQuote.call(ctx, { action: 'DEPLOY', params: ['0', CODE_B64, '500000', ''], source: 'src' });
                assert.strictEqual(q.valid, false);
                assert.ok(/LTC\/USD/.test(q.error), q.error);
                assert.strictEqual(q.requiredFeeSats, undefined);
            });

            it('XEXEC refusal on a native-only chain does not advise the XCHAIN lane', async function () {
                let util = makeUtil('DOGE', FEE_DEST);
                let { ctx } = makeCtx(util, makeDb({ prices: BTC_PRICES }));
                let q = await ctx.computeFeeQuote.call(ctx, { action: 'XEXEC', params: ['0', 'x'], source: 'src' });
                assert.strictEqual(q.supported, false);
                assert.ok(!/pay the fee in XCHAIN/.test(q.error), 'DOGE has no XCHAIN fee lane: ' + q.error);
                assert.ok(/DOGE/.test(q.error), q.error);
                // BTC keeps the historical advice, which is followable there.
                let btc = makeCtx(makeUtil('BTC', FEE_DEST), makeDb({ prices: BTC_PRICES }));
                let qb = await btc.ctx.computeFeeQuote.call(btc.ctx, { action: 'BATCH', params: ['0', 'x'], source: 'src' });
                assert.ok(/pay the fee in XCHAIN/.test(qb.error), qb.error);
            });
        });
    });
});

describe('native coin fee quote @regression @tier1', function () {
    describe('computeFeeQuote() [dry-run-backed default]', function () {
        describe('static (no-VM) quotes for DEPLOY/EXECUTE @regression', function () {
            it('a pre-activation schedule that cannot price the action fails closed to the refusal', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                delete util.config['GAS_SCHEDULE'].VM_EXECUTE_BASE;
                let { ctx } = makeCtx(util, makeDb({ prices: LTC_PRICES }));
                let q = await ctx.computeFeeQuote.call(ctx, { action: 'EXECUTE', params: ['0', 'c1', 'm'], source: 'src' });
                assert.strictEqual(q.supported, false, 'a missing schedule key must not quote 0 or NaN');
                assert.strictEqual(q.requiredFeeSats, undefined);
            });

            it('an over-long CODE_ENCODING is rejected without being decoded', async function () {
                let util = makeUtil('LTC', FEE_DEST);
                let { ctx } = makeCtx(util, makeDb({ prices: LTC_PRICES }));
                let q = await ctx.computeFeeQuote.call(ctx,
                    { action: 'DEPLOY', params: ['0', 'A'.repeat(200000), '500000', ''], source: 'src' });
                assert.strictEqual(q.valid, false);
                assert.strictEqual(q.error, 'invalid: CODE_ENCODING (exceeds max size)');
            });

            it('no FEE_DESTINATION still short-circuits before any static pricing', async function () {
                let util = makeUtil('LTC', PLACEHOLDER);
                let { ctx } = makeCtx(util, makeDb({ prices: LTC_PRICES }));
                let q = await ctx.computeFeeQuote.call(ctx, { action: 'DEPLOY', params: ['0', CODE_B64, '500000', ''], source: 'src' });
                assert.strictEqual(q.supported, false);
                assert.ok(/not enabled/.test(q.error), q.error);
            });
        });
    });
});
