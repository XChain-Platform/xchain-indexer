// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// Deferred chunked-DEPLOY assembly (DEPLOY_DEFERRED_ASSEMBLY): a chunk group deploys
// exactly once, in the block where its LAST piece confirms, whatever order the pieces
// confirm in. An assembler that lands early is PENDING; the carrier that completes the
// group runs the deployment at its own action and consumes the assembler.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon  = require('sinon');
const { B64, CODE, HASH, assemblerRow, carrierChunk, buildHarness, assemblerData, carrierData } =
    require('./deploy_deferred.test/helpers/harness.js');

let indexer, ctx, db, handler, ledgerWrites;

function build(options) {
    ({ indexer, ctx, db, handler, ledgerWrites } = buildHarness(options));
}

const execRow = () => db.createContractExecution.firstCall.args[0];
const contractRow = () => db.createContract.firstCall.args[0];
const totalDebited = () => ledgerWrites.reduce((n, w) => n + w.debits.length, 0);

describe('Deferred chunked DEPLOY assembly @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    describe('R2: the assembler lands', function () {

        it('lands PENDING under the DECLARED hash with empty code when the group is incomplete', async function () {
            build({ chunkRows: [] });
            const data = assemblerData();
            await handler.parse(['2', HASH, '100000', 'x'], data, null);
            assert.strictEqual(data['STATUS'], 'pending: CODE_HASH (awaiting chunks)');
            assert.strictEqual(contractRow().STATUS, 'pending: CODE_HASH (awaiting chunks)');
            assert.strictEqual(contractRow().CODE_HASH, HASH);   // NOT sha256('')
            assert.strictEqual(contractRow().CODE, '');
            assert.strictEqual(execRow().ERROR_MESSAGE, null);   // a pending landing is not a failure
        });

        it('lands PENDING when a middle position is missing, not just when no chunks exist at all', async function () {
            // 'missing chunk i' is the OTHER repairable (incomplete) assembly verdict: only
            // position 0 of a declared 2-chunk group has arrived. Same landing as no-chunks-at-all.
            build({ chunkRows: [carrierChunk({ chunk_index: 0, total_chunks: 2, action_index: 10 })] });
            const data = assemblerData();
            await handler.parse(['2', HASH, '100000', 'x'], data, null);
            assert.strictEqual(data['STATUS'], 'pending: CODE_HASH (awaiting chunks)');
            assert.strictEqual(contractRow().CODE_HASH, HASH);
            assert.strictEqual(contractRow().CODE, '');
        });

        it('charges the base gas at the assembler and records the mode it paid in', async function () {
            build({ chunkRows: [] });
            await handler.parse(['2', HASH, '100000', 'x'], assemblerData(), null);
            assert.strictEqual(Number(execRow().GAS_USED), 100000);          // VM_DEPLOY_BASE
            assert.strictEqual(Number(execRow().GAS_LIMIT), 100000);
            assert.strictEqual(execRow().INPUT_PARAMS, 'x');
            assert.strictEqual(execRow().FEE_PAYMENT_MODE, 2);
            assert.strictEqual(execRow().ASSEMBLER_ACTION_INDEX, null);
            assert.strictEqual(ledgerWrites.length, 1);
            assert.strictEqual(ledgerWrites[0].debits.length, 1);
            assert.strictEqual(String(ledgerWrites[0].debits[0][1]), '1');   // 100000 * 0.00001
        });

        it('keeps a pending native assembler chosen-limit payment in a batch', async function () {
            build({ chunkRows: [] });
            indexer.util.detectFeePaymentMode = () => 'native';
            sinon.stub(indexer.util, 'validateNativeCoinFee').callsFake(async (data, fees) => {
                assert.strictEqual(String(fees.NATIVE_FEE_BUDGET_AMOUNT), '2');
                data.BATCH_VALUE_LEDGER.nativeFeeConsumed = '2.00000000';
                return { valid: true, nativeCoinAmount: '2.00000000',
                    baseNativeCoinAmount: '1.00000000', minAcceptableAmount: '0.95000000',
                    nativeCoin: 'BTC', oracleRound: 7 };
            });
            const data = assemblerData({
                TX_OUTPUTS: [{ address: 'fee', value: '2.00000000' }],
                BATCH_VALUE_LEDGER: { nativeFeeConsumed: '0.00000000' },
            });
            await handler.parse(['2', HASH, '100000', ''], data, null);
            assert.strictEqual(data.STATUS, 'pending: CODE_HASH (awaiting chunks)');
            assert.strictEqual(data.BATCH_VALUE_LEDGER.nativeFeeConsumed, '2.00000000');
            assert.strictEqual(data.NATIVE_COIN_AMOUNT, '2.00000000');
        });

        it('creates no address, no state and no permissions, and runs no VM code', async function () {
            build({ chunkRows: [] });
            await handler.parse(['2', HASH, '100000', 'x'], assemblerData(), null);
            assert.strictEqual(db.createAddress.callCount, 0);
            assert.strictEqual(db.createContractState.callCount, 0);
            assert.strictEqual(db.createContractPermission.callCount, 0);
            assert.strictEqual(ctx.vm.execute.callCount, 0);
            assert.strictEqual(ctx.vm.validateSyntax.callCount, 0);
        });

    });
});

describe('Deferred chunked DEPLOY assembly @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    describe('R2: the assembler lands', function () {

        it('rejects a second assembler while one is pending, and charges it nothing', async function () {
            build({ chunkRows: [], pendingAssembler: assemblerRow() });
            const data = assemblerData({ ACTION_INDEX: 800 });
            await handler.parse(['2', HASH, '100000', 'x'], data, null);
            assert.strictEqual(data['STATUS'], 'invalid: CODE_HASH (duplicate pending)');
            assert.strictEqual(totalDebited(), 0);
        });

        it('refuses to land pending with parameters its execution row cannot hold, and charges nothing', async function () {
            build({ chunkRows: [] });
            const data = assemblerData();
            await handler.parse(['2', HASH, '100000', 'x'.repeat(65536)], data, null);
            assert.strictEqual(data['STATUS'], 'invalid: CONSTRUCTOR_PARAMS (exceeds 65535 bytes)');
            assert.strictEqual(totalDebited(), 0);
        });

        it('lands pending with parameters of exactly the column size', async function () {
            build({ chunkRows: [] });
            const data = assemblerData();
            await handler.parse(['2', HASH, '100000', 'x'.repeat(65535)], data, null);
            assert.strictEqual(data['STATUS'], 'pending: CODE_HASH (awaiting chunks)');
            assert.strictEqual(execRow().INPUT_PARAMS.length, 65535);
        });

        it('deploys a complete group whatever the size of its parameters', async function () {
            build({ chunkRows: [carrierChunk({ action_index: 10 })] });
            const data = assemblerData();
            await handler.parse(['2', HASH, '100000', 'x'.repeat(65536)], data, null);
            assert.strictEqual(data['STATUS'], 'valid');
            assert.strictEqual(ctx.vm.execute.lastCall.args[0].params[0].length, 65536);
        });

        it('deploys immediately and records the winning carrier for a complete group', async function () {
            build({ chunkRows: [carrierChunk({ action_index: 10 })] });
            const data = assemblerData();
            await handler.parse(['2', HASH, '100000', 'x'], data, null);
            assert.strictEqual(data['STATUS'], 'valid');
            assert.strictEqual(Number(contractRow().ACTION_INDEX), 700);
            assert.strictEqual(execRow().ASSEMBLER_ACTION_INDEX, 10);
            assert.strictEqual(db.getPendingDeployAssembler.callCount, 0);
        });

        it('lets the fee-mode reject win over the chunk verdict', async function () {
            build({ chunkRows: [] });
            // A native-fee chain with no fee output: post-activation the fee check runs BEFORE
            // the pending landing, so this assembler is rejected rather than parked pending.
            indexer.util.detectFeePaymentMode = () => 'rejected';
            const data = assemblerData();
            await handler.parse(['2', HASH, '100000', 'x'], data, null);
            assert.strictEqual(data['STATUS'], 'invalid: insufficient fee (native coin output required)');
        });

        it('lets the sleeping reject win over the chunk verdict', async function () {
            build({ chunkRows: [] });
            db.isActionAllowed.resolves(false);
            const data = assemblerData();
            await handler.parse(['2', HASH, '100000', 'x'], data, null);
            assert.strictEqual(data['STATUS'], 'invalid: SOURCE (sleeping)');
        });

    });
});

describe('Deferred chunked DEPLOY assembly @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    describe('R2: the assembler lands', function () {

        it('lets the chunk verdict win over a broken native fee below the flag day', async function () {
            // Pre-activation: the incomplete-group error is assigned BEFORE the fee/sleeping
            // checks even run (deploy.js's `else { error = assembly.error; }` branch), so a
            // simultaneously-broken fee output cannot surface here as it does post-activation.
            build({ gateOn: false, chunkRows: [] });
            indexer.util.detectFeePaymentMode = () => 'rejected';
            const data = assemblerData();
            await handler.parse(['2', HASH, '100000', 'x'], data, null);
            assert.strictEqual(data['STATUS'], 'invalid: CODE_HASH (no chunks)');
        });

        it('lets the chunk verdict win over a sleeping source below the flag day', async function () {
            build({ gateOn: false, chunkRows: [] });
            db.isActionAllowed.resolves(false);
            const data = assemblerData();
            await handler.parse(['2', HASH, '100000', 'x'], data, null);
            assert.strictEqual(data['STATUS'], 'invalid: CODE_HASH (no chunks)');
        });

        it('pays the base fee via a native output at the assembler, recording mode 1', async function () {
            build({ chunkRows: [] });
            indexer.util.detectFeePaymentMode = () => 'native';
            indexer.util.validateNativeCoinFee = async () => ({ valid: true, nativeCoinAmount: '0.001', nativeCoin: 'BTC', oracleRound: 7 });
            const data = assemblerData();
            await handler.parse(['2', HASH, '100000', ''], data, null);
            assert.strictEqual(data['STATUS'], 'pending: CODE_HASH (awaiting chunks)');
            assert.strictEqual(execRow().FEE_PAYMENT_MODE, 1);
            assert.strictEqual(totalDebited(), 0);   // native: the base rides the tx output, not the ledger
        });

        it('is unchanged below the flag day: an early assembler is invalid and pays no gas', async function () {
            build({ gateOn: false, chunkRows: [] });
            const data = assemblerData();
            await handler.parse(['2', HASH, '100000', 'x'], data, null);
            assert.strictEqual(data['STATUS'], 'invalid: CODE_HASH (no chunks)');
            assert.strictEqual(db.getPendingDeployAssembler.callCount, 0);
            assert.strictEqual(totalDebited(), 0);
        });
    });

});

describe('Deferred chunked DEPLOY assembly @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    describe('R1 + R3: the carrier that completes the group deploys it', function () {

        it('deploys at the completing carrier with the assembler recorded on the execution row', async function () {
            build({ chunkRows: [carrierChunk()], pendingAssembler: assemblerRow() });
            const data = carrierData();
            await handler.parse(['4', HASH, '0', '1', B64], data, null);
            assert.strictEqual(contractRow().CODE, CODE);
            assert.strictEqual(contractRow().CODE_HASH, HASH);
            assert.strictEqual(contractRow().STATUS, 'valid');
            assert.strictEqual(Number(contractRow().ACTION_INDEX), 902);
            assert.strictEqual(Number(execRow().ACTION_INDEX), 902);
            assert.strictEqual(Number(execRow().CONTRACT_INDEX), 902);
            assert.strictEqual(execRow().ASSEMBLER_ACTION_INDEX, 700);
            // The contract's permanent derived address is the COMPLETING action's.
            assert.ok(db.createAddress.getCalls().some(c => c.args[0] === 'C:BTC:902'));
            // The carrier keeps its own verdict; the deployment's lives on the contract rows.
            assert.strictEqual(data['STATUS'], 'valid');
        });

        it('takes the wire parameters from the assembler and the transaction context from the carrier', async function () {
            // slash_destination_id is stored as an address id and must round-trip back to the
            // address createContract re-interns.
            build({ chunkRows: [carrierChunk()], pendingAssembler: assemblerRow({ gas_limit: 77000, input_params: 'a|b', cooldown_blocks: 50, slash_destination_id: 9 }) });
            db.getAddressById.resolves('mjrCrhL4qjKo1oGYJb78Lp8GoBiF6yFTZM');
            await handler.parse(['4', HASH, '0', '1', B64], carrierData(), null);
            assert.strictEqual(Number(execRow().GAS_LIMIT), 77000);
            assert.strictEqual(execRow().INPUT_PARAMS, 'a|b');
            assert.strictEqual(Number(contractRow().COOLDOWN_BLOCKS), 50);
            assert.strictEqual(contractRow().SLASH_DESTINATION, 'mjrCrhL4qjKo1oGYJb78Lp8GoBiF6yFTZM');
            assert.deepStrictEqual(ctx.vm.execute.lastCall.args[0].params, ['a', 'b']);
            assert.strictEqual(ctx.vm.execute.lastCall.args[0].contractAddress, 'C:BTC:902');
            assert.strictEqual(ctx.vm.execute.lastCall.args[0].actionIndex, 902);
        });

        it('assembles from a bound that INCLUDES the completing carrier and excludes anything above it', async function () {
            build({ chunkRows: [carrierChunk({ chunk_index: 0, total_chunks: 2 }),
                                carrierChunk({ chunk_index: 1, total_chunks: 2, action_index: 903 })],
                    pendingAssembler: assemblerRow() });
            await handler.parse(['4', HASH, '0', '2', B64], carrierData(), null);
            assert.strictEqual(Number(db.getDeployChunksForAssembly.firstCall.args[2]), 903);
            // Position 1 sits ABOVE this carrier, so the group is still incomplete: nothing deploys.
            assert.strictEqual(db.createContract.callCount, 0);
        });

    });
});

describe('Deferred chunked DEPLOY assembly @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    describe('R1 + R3: the carrier that completes the group deploys it', function () {

        it('writes the carrier fee and the deployment fee in ONE ledger call', async function () {
            build({ chunkRows: [carrierChunk()], pendingAssembler: assemblerRow() });
            await handler.parse(['4', HASH, '0', '1', B64], carrierData(), null);
            assert.strictEqual(ledgerWrites.length, 1);
            assert.strictEqual(ledgerWrites[0].action, '902');
            assert.strictEqual(ledgerWrites[0].debits.length, 2);
            // Charge decoded bytes and constructor gas; the assembler already paid the base.
            assert.strictEqual(String(ledgerWrites[0].debits[1][1]), '0.0558');
            assert.strictEqual(Number(execRow().GAS_USED), 5580);
        });

        it('runs at the balance-bought ceiling when the source was drained after assembly', async function () {
            build({ balance: '0.4', chunkRows: [carrierChunk()], pendingAssembler: assemblerRow() });
            const data = carrierData();
            await handler.parse(['4', HASH, '0', '1', B64], data, null);
            assert.strictEqual(contractRow().STATUS, 'valid');
            assert.strictEqual(ctx.vm.execute.callCount, 2);
            assert.strictEqual(ctx.vm.execute.lastCall.args[0].gasCeiling, 38620);
            assert.strictEqual(execRow().GAS_USED, 5580);
            assert.strictEqual(execRow().ASSEMBLER_ACTION_INDEX, 700); // the assembler is still consumed
            assert.strictEqual(ledgerWrites.length, 1);
            assert.strictEqual(ledgerWrites[0].debits.length, 2);
            assert.strictEqual(String(ledgerWrites[0].debits[0][1]), '0.008');
            assert.strictEqual(String(ledgerWrites[0].debits[1][1]), '0.0558');
        });

        it('consumes the assembler when the assembled bytes do not match the declared hash', async function () {
            const wrong = carrierChunk({ code_part: Buffer.from('module.exports = {};', 'utf8').toString('base64') });
            build({ chunkRows: [wrong], pendingAssembler: assemblerRow() });
            const data = carrierData();
            await handler.parse(['4', HASH, '0', '1', wrong.code_part], data, null);
            assert.strictEqual(contractRow().STATUS, 'invalid: CODE_HASH (assembly mismatch)');
            assert.strictEqual(execRow().ASSEMBLER_ACTION_INDEX, 700);
            assert.strictEqual(data['STATUS'], 'valid');   // the carrier itself was fine
        });

    });
});

describe('Deferred chunked DEPLOY assembly @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    describe('R1 + R3: the carrier that completes the group deploys it', function () {

        it('completes nothing from an INVALID carrier', async function () {
            build({ chunkRows: [carrierChunk()], pendingAssembler: assemblerRow() });
            const data = carrierData();
            await handler.parse(['4', HASH, '5', '1', B64], data, null);   // CHUNK_INDEX out of range
            assert.strictEqual(data['STATUS'], 'invalid: CHUNK_INDEX (out of range)');
            assert.strictEqual(db.createContract.callCount, 0);
            assert.strictEqual(db.getPendingDeployAssembler.callCount, 0);
        });

        it('completes nothing when no assembler is pending (a duplicate slice after the deploy)', async function () {
            build({ chunkRows: [carrierChunk()], pendingAssembler: null });
            await handler.parse(['4', HASH, '0', '1', B64], carrierData(), null);
            assert.strictEqual(db.createContract.callCount, 0);
            assert.strictEqual(db.getDeployChunksForAssembly.callCount, 0);
        });

        it('never debits XCHAIN when the assembler paid its base natively', async function () {
            build({ chunkRows: [carrierChunk()], pendingAssembler: assemblerRow({ fee_payment_mode: 1, input_params: '' }) });
            const read = await ctx.vm.readManifest();
            ctx.vm.readManifest.resolves({ ...read, manifest: { ...read.manifest, hasInitialize: false } });
            indexer.util.detectFeePaymentMode = () => 'native';
            indexer.util.validateNativeCoinFee = async () => ({ valid: true, nativeCoinAmount: '0.001', nativeCoin: 'BTC', oracleRound: 7 });
            await handler.parse(['4', HASH, '0', '1', B64], carrierData(), null);
            assert.strictEqual(contractRow().STATUS, 'valid');
            assert.strictEqual(execRow().FEE_PAYMENT_MODE, 1);
            assert.strictEqual(totalDebited(), 0);

            // An inline native deployment has no decoded-byte supplement.
            build({ chunkRows: [] });
            indexer.util.detectFeePaymentMode = () => 'native';
            indexer.util.validateNativeCoinFee = async () => ({ valid: true, nativeCoinAmount: '0.001', nativeCoin: 'BTC', oracleRound: 7 });
            await handler.parse(['0', B64, '100000', 'x'], carrierData({ FORMAT: 0, ACTION_INDEX: 950 }), null);
            assert.strictEqual(contractRow().STATUS, 'valid');
            assert.strictEqual(totalDebited(), 0);
        });

        it('is unchanged below the flag day: a carrier never looks for an assembler', async function () {
            build({ gateOn: false, chunkRows: [carrierChunk()], pendingAssembler: assemblerRow() });
            await handler.parse(['4', HASH, '0', '1', B64], carrierData(), null);
            assert.strictEqual(db.getPendingDeployAssembler.callCount, 0);
            assert.strictEqual(db.createContract.callCount, 0);
        });
    });

});

describe('Deferred chunked DEPLOY assembly @regression @tier2', function () {
    afterEach(function () { sinon.restore(); });

    describe('Gas parity: A + C sum to an inline deploy of the same source', function () {

        it("A's base gas_used plus C's constructor gas_used equals a single inline deploy's total", async function () {
            // DEPLOY_CHUNKED always charges VM_DEPLOY_BASE alone (its v4 carriers already paid
            // per-byte separately), while DEPLOY_INLINE also charges per byte for the code
            // itself. Neutralizing VM_DEPLOY_PER_BYTE collapses the two bases to the same
            // number, isolating the claim under test (the per-byte asymmetry between a
            // carrier's b64 slice and an inline deploy's decoded bytes is a separate,
            // already-documented approximation - deploy_chunk.js's file header "net cost ~=" -
            // not this one).
            const CTOR_GAS = 4242;
            const zero = { VM_DEPLOY_PER_BYTE: 0 };

            build({ chunkRows: [], ctorGas: CTOR_GAS, scheduleOverrides: zero });
            await handler.parse(['2', HASH, '100000', 'x'], assemblerData(), null);
            const gasAtA = Number(execRow().GAS_USED);

            build({ chunkRows: [carrierChunk()], pendingAssembler: assemblerRow(), ctorGas: CTOR_GAS, scheduleOverrides: zero });
            await handler.parse(['4', HASH, '0', '1', B64], carrierData(), null);
            const gasAtC = Number(execRow().GAS_USED);

            build({ ctorGas: CTOR_GAS, scheduleOverrides: zero });
            await handler.parse(['0', B64, '100000', 'x'], carrierData({ FORMAT: 0, ACTION_INDEX: 950 }), null);
            const gasInline = Number(execRow().GAS_USED);

            assert.strictEqual(gasAtA, 100000);      // VM_DEPLOY_BASE
            assert.strictEqual(gasAtC, CTOR_GAS);    // constructor only (the deploy gas split)
            assert.strictEqual(gasInline, 100000 + CTOR_GAS);
            assert.strictEqual(gasAtA + gasAtC, gasInline);
        });
    });
});
