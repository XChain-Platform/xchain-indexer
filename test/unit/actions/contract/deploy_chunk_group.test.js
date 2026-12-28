// Copyright (c) 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const sinon = require('sinon');
const registry = require('../../../../src/consensus/gate_registry');
const pricing = require('../../../../src/actions/actions_class/fee_pricing');
const { sourceGas } = require('xchain-vm/src/metering/source_price.js');
const fs = require('fs');
const path = require('path');
const { makeMigrationDb, toSqlite } = require('../../../helpers/sqlMigrationDb');
const { CODE, HASH, B64, carrierChunk, assemblerRow, buildHarness, assemblerData, carrierData } =
    require('./deploy_deferred.test/helpers/harness.js');

const GATE = 'deploy_chunk_group_activation.DEPLOY_CHUNK_GROUP_ACTIVATION';
const BUDGET_GATE = 'vm_allocation_meter_activation.VM_ALLOCATION_METER_ACTIVATION';
const REFUSED = 'invalid: CODE_HASH (native-paid constructor needs every chunk first)';

function harness(active = true, options = {}){
    const h = buildHarness({ chunkRows: [carrierChunk({ action_index: 10 })], ctorGas: 0, ...options });
    const original = registry.activeAt.bind(registry);
    sinon.stub(registry, 'activeAt').callsFake((key, ...args) => key === GATE ? active : original(key, ...args));
    return h;
}

function native(h, paid = '2'){
    h.indexer.util.detectFeePaymentMode = () => 'native';
    h.indexer.util.validateNativeCoinFee = sinon.stub().callsFake(async (data, fees) => {
        if(h.indexer.util.bcgt(fees.AMOUNT, paid))
            return { valid: false, error: 'native fee output too small' };
        data.BATCH_FEE_LEDGER.nativeFeeConsumed = '0.001';
        return { valid: true, nativeCoinAmount: '0.001', nativeCoin: 'BTC', oracleRound: 7 };
    });
}

async function assemble(h, overrides = {}){
    const data = assemblerData(overrides);
    await h.handler.parse(['2', HASH, '100000', 'x'], data, null);
    return data;
}

function byteFee(h){
    return h.indexer.util.bcmul(Buffer.byteLength(CODE) * h.indexer.config.GAS_SCHEDULE.VM_DEPLOY_PER_BYTE,
        h.indexer.config.GAS_PRICE, 8);
}

// The load check runs in the VM too, so count only the calls of the constructor.
function constructorRuns(h){
    return h.ctx.vm.execute.getCalls().filter(c => c.args[0].method === 'initialize').length;
}

function debits(h){ return h.ledgerWrites.flatMap(w => w.debits); }

// Model persisted execution markers so a second action reads the first action's write.
function persistMarkers(h){
    const records = [];
    h.db.createContractExecution.callsFake(async row => records.push({ ...row }));
    h.db.doQuery.callsFake(async (sql, args) => {
        assert.match(sql, /ce\.assembler_action_index=dc\.action_index/);
        assert.match(sql, /ce\.assembler_action_index=pa\.action_index/);
        assert.deepStrictEqual(args, [1, HASH, args[2], 1, HASH, args[2]]);
        return records.some(row => row.ASSEMBLER_ACTION_INDEX !== null &&
            Number(row.ACTION_INDEX) < Number(args[2])) ? [{ consumed: 1 }] : [];
    });
    return records;
}

describe('DEPLOY chunk group activation @regression @tier2', function () {
    afterEach(() => sinon.restore());

    it('arms mainnet at the 1.0.2 heights and arms every testnet coin at its own height', function () {
        const row = registry.get(GATE);
        assert.strictEqual(row.mainnet, 981500);
        assert.strictEqual(registry.activeAt(GATE, 'mainnet', 'LTC', 3235499, null), false);
        assert.strictEqual(registry.activeAt(GATE, 'mainnet', 'LTC', 3235500, null), true);
        const testnetHeights = { BTC: 166300, LTC: 5162100, DOGE: 68166900 };
        for(const coin of ['BTC', 'LTC', 'DOGE']){
            assert.strictEqual(registry.activeAt(GATE, 'testnet', coin, testnetHeights[coin] - 1, null), false);
            assert.strictEqual(registry.activeAt(GATE, 'testnet', coin, testnetHeights[coin], null), true);
        }
        assert.strictEqual(row.testnet, 9999999999);
    });

    it('refuses replay after a paid immediate assembly without rereading the chunks', async function () {
        const h = harness();
        persistMarkers(h);
        assert.strictEqual((await assemble(h)).STATUS, 'valid');
        assert.strictEqual((await assemble(h, { ACTION_INDEX: 800 })).STATUS,
            'invalid: CODE_HASH (chunk group consumed)');
        assert.strictEqual(h.db.getDeployChunksForAssembly.callCount, 1);
        assert.strictEqual(h.ctx.vm.validateSyntax.callCount, 1);
        assert.strictEqual(h.db.createContractExecution.firstCall.args[0].ASSEMBLER_ACTION_INDEX, 10);
    });

    it('executes both consumption joins against the schema with source, hash and action bounds', async function () {
        const h = harness();
        for(const deferred of [false, true]){
            const sqlDb = makeMigrationDb(['deploy_chunks.sql', 'contract_executions.sql']);
            try {
                const ddl = fs.readFileSync(path.join(__dirname, '../../../../src/sql/contracts.sql'), 'utf8');
                sqlDb.db.exec(toSqlite(ddl).replace(/CREATE FULLTEXT INDEX[^;]+;/g, ''));
                const group = { action_index: 10, source_id: 1, code_hash: HASH, block_index: 100 };
                sqlDb.insert(deferred ? 'contracts' : 'deploy_chunks', deferred
                    ? { ...group, code: CODE }
                    : { ...group, chunk_index: 0, total_chunks: 1, code_part: B64 });
                sqlDb.insert('contract_executions', { action_index: 700, caller_id: 1,
                    gas_used: 100000, gas_limit: 100000, status_id: 1, block_index: 100,
                    assembler_action_index: 10 });
                h.db.doQuery.callsFake(async (sql, args) => {
                    // SQLite requires SELECT FROM around MySQL's parenthesized UNION arms.
                    return sqlDb.rows(sql.replace(/\(SELECT/g, 'SELECT * FROM (SELECT'), args);
                });
                assert.strictEqual((await assemble(h, { ACTION_INDEX: 700 })).STATUS, 'valid');
                assert.strictEqual((await assemble(h, { ACTION_INDEX: 701 })).STATUS,
                    'invalid: CODE_HASH (chunk group consumed)');
                sqlDb.db.exec('UPDATE contract_executions SET assembler_action_index=NULL');
                assert.strictEqual((await assemble(h, { ACTION_INDEX: 701 })).STATUS, 'valid');
                sqlDb.db.exec('UPDATE contract_executions SET assembler_action_index=10');
                sqlDb.db.exec('UPDATE ' + (deferred ? 'contracts' : 'deploy_chunks') + ' SET source_id=2');
                assert.strictEqual((await assemble(h, { ACTION_INDEX: 701 })).STATUS, 'valid');
                sqlDb.db.prepare('UPDATE ' + (deferred ? 'contracts' : 'deploy_chunks') +
                    ' SET source_id=1, code_hash=?').run('0'.repeat(64));
                assert.strictEqual((await assemble(h, { ACTION_INDEX: 701 })).STATUS, 'valid');
            } finally {
                sqlDb.close();
            }
        }
    });

    it('charges decoded bytes in both the execution record and ledger', async function () {
        const h = harness();
        await assemble(h);
        const expectedGas = h.indexer.config.GAS_SCHEDULE.VM_DEPLOY_BASE +
            Buffer.byteLength(CODE) * h.indexer.config.GAS_SCHEDULE.VM_DEPLOY_PER_BYTE;
        assert.strictEqual(h.db.createContractExecution.firstCall.args[0].GAS_USED, expectedGas);
        assert.strictEqual(String(debits(h)[0][1]), String(h.indexer.util.bcmul(expectedGas, h.indexer.config.GAS_PRICE, 8)));
    });

    it('checks payment before lint and manifest and does not consume unpaid groups', async function () {
        const h = harness(true, { balance: '0' });
        h.ctx.vm.validateSyntax.returns({ valid: false, error: 'bad syntax' });
        assert.strictEqual((await assemble(h)).STATUS, 'invalid: insufficient funds (GAS)');
        assert.strictEqual(h.ctx.vm.validateSyntax.callCount, 0);
        assert.strictEqual(h.ctx.vm.readManifest.callCount, 0);
        assert.strictEqual(h.db.createContractExecution.firstCall.args[0].ASSEMBLER_ACTION_INDEX, null);
        assert.deepStrictEqual(debits(h), []);
    });

    it('checks payment before executor availability after activation', async function () {
        const h = harness(true, { balance: '0' });
        h.ctx.vm = null;
        assert.strictEqual((await assemble(h)).STATUS, 'invalid: insufficient funds (GAS)');
    });

    it('consumes a funded group even when lint rejects it', async function () {
        const h = harness();
        persistMarkers(h);
        h.ctx.vm.validateSyntax.returns({ valid: false, error: 'bad syntax' });
        assert.strictEqual((await assemble(h)).STATUS, 'invalid: CODE_ENCODING (bad syntax)');
        assert.strictEqual((await assemble(h, { ACTION_INDEX: 800 })).STATUS,
            'invalid: CODE_HASH (chunk group consumed)');
    });

    it('accepts a zero-GAS immediate native payer paying base and source gas', async function () {
        const h = harness(true, { balance: '0' });
        const manifestRead = await h.ctx.vm.readManifest();
        h.ctx.vm.readManifest.resolves({ ...manifestRead, sourceGas: sourceGas(CODE) });
        h.ctx.vm.readManifest.resetHistory();
        const execution = await h.ctx.vm.execute();
        h.ctx.vm.execute.resolves({ ...execution, gasUsed: sourceGas(CODE) });
        h.ctx.vm.execute.resetHistory();
        const expectedFee = String(h.indexer.util.bcadd('1',
            h.indexer.util.bcmul(sourceGas(CODE), h.indexer.config.GAS_PRICE, 8), 8));
        native(h, expectedFee);
        const debit = sinon.spy(h.indexer.util, 'debitBalances');
        const data = await assemble(h, { BATCH_FEE_LEDGER: { nativeFeeConsumed: '0' } });
        assert.strictEqual(data.STATUS, 'valid');
        assert.strictEqual(String(h.indexer.util.validateNativeCoinFee.firstCall.args[1].AMOUNT), expectedFee);
        assert.strictEqual(h.db.createContractExecution.firstCall.args[0].GAS_USED,
            100000 + sourceGas(CODE));
        assert.strictEqual(h.db.createContractExecution.firstCall.args[0].FEE_PAYMENT_MODE, 1);
        assert.strictEqual(debit.callCount, 0);
        assert.deepStrictEqual(debits(h), []);
    });

    it('refuses an immediate native output short of base before state changes', async function () {
        const h = harness();
        native(h, '0.9');
        const debit = sinon.spy(h.indexer.util, 'debitBalances');
        const ledger = { nativeFeeConsumed: '0' };
        const data = await assemble(h, { BATCH_FEE_LEDGER: ledger });
        assert.strictEqual(data.STATUS, 'invalid: native fee output too small');
        assert.strictEqual(ledger.nativeFeeConsumed, '0');
        assert.strictEqual(data.NATIVE_COIN_AMOUNT, undefined);
        assert.strictEqual(h.ctx.vm.validateSyntax.callCount, 0);
        assert.strictEqual(h.ctx.vm.readManifest.callCount, 0);
        assert.strictEqual(h.ctx.vm.execute.callCount, 0);
        assert.strictEqual(h.db.createContractState.callCount, 0);
        assert.strictEqual(h.db.createContractExecution.firstCall.args[0].ASSEMBLER_ACTION_INDEX, null);
        assert.strictEqual(debit.callCount, 0);
        assert.deepStrictEqual(debits(h), []);
    });

    it('gives a base-only deferred native payer no free constructor work and consumes the group', async function () {
        const h = harness(true, { balance: '0', chunkRows: [carrierChunk()],
            pendingAssembler: assemblerRow({ fee_payment_mode: 1 }), ctorGas: 5000 });
        native(h);
        persistMarkers(h);
        const debit = sinon.spy(h.indexer.util, 'debitBalances');
        await h.handler.parse(['4', HASH, '0', '1', B64],
            carrierData({ BATCH_FEE_LEDGER: { nativeFeeConsumed: '0' } }), null);
        assert.strictEqual(h.db.createContract.firstCall.args[0].STATUS, REFUSED);
        assert.strictEqual(h.db.createContractExecution.firstCall.args[0].FEE_PAYMENT_MODE, 1);
        assert.strictEqual(h.db.createContractExecution.firstCall.args[0].GAS_USED, 0);
        assert.strictEqual(constructorRuns(h), 0);
        assert.strictEqual(h.indexer.util.validateNativeCoinFee.callCount, 1);
        assert.strictEqual(debit.callCount, 0);
        assert.deepStrictEqual(debits(h), []);
        assert.strictEqual((await assemble(h, { ACTION_INDEX: 1000 })).STATUS,
            'invalid: CODE_HASH (chunk group consumed)');
    });

    // The code alone decides at the last carrier: this group names no parameters.
    it('refuses a deferred native constructor at the last chunk without reading a price', async function () {
        const h = harness(true, { chunkRows: [carrierChunk()],
            pendingAssembler: assemblerRow({ fee_payment_mode: 1, input_params: '' }) });
        h.indexer.util.getFeeOraclePrices = sinon.stub().rejects(new Error('no price may be read here'));
        const carrier = carrierData();
        await h.handler.parse(['4', HASH, '0', '1', B64], carrier, null);
        assert.strictEqual(carrier.STATUS, 'valid', 'the chunk itself stays stored');
        assert.strictEqual(h.db.createContract.firstCall.args[0].STATUS, REFUSED);
        assert.strictEqual(h.db.createAddress.callCount, 0);
        assert.strictEqual(constructorRuns(h), 0);
    });

    it('refuses a native-paid assembler with parameters while chunks are missing', async function () {
        const h = harness(true, { chunkRows: [] });
        native(h);
        const data = await assemble(h, { BATCH_FEE_LEDGER: { nativeFeeConsumed: '0' } });
        assert.strictEqual(data.STATUS, REFUSED);
        const row = h.db.createContractExecution.firstCall.args[0];
        assert.strictEqual(row.ASSEMBLER_ACTION_INDEX, null, 'the group stays free for a new assembler');
        assert.deepStrictEqual(debits(h), []);
    });

    it('runs a deferred native constructor as before below the constructor budget height', async function () {
        const h = harness(true, { chunkRows: [carrierChunk()],
            pendingAssembler: assemblerRow({ fee_payment_mode: 1 }) });
        const live = registry.activeAt;
        registry.activeAt.restore();
        sinon.stub(registry, 'activeAt').callsFake((key, ...args) => key !== BUDGET_GATE && live(key, ...args));
        await h.handler.parse(['4', HASH, '0', '1', B64], carrierData(), null);
        assert.strictEqual(h.db.createContract.firstCall.args[0].STATUS, 'valid');
        assert.strictEqual(constructorRuns(h), 1);
    });

    for(const format of ['2', '3']){
        it('quotes decoded bytes from the source and hash for activated format ' + format, async function () {
            const h = harness();
            const manifestRead = await h.ctx.vm.readManifest();
            h.ctx.vm.readManifest.resolves({ ...manifestRead, sourceGas: sourceGas(CODE) });
            h.ctx.vm.readManifest.resetHistory();
            const execution = await h.ctx.vm.execute();
            h.ctx.vm.execute.resolves({ ...execution, gasUsed: sourceGas(CODE) });
            h.ctx.vm.execute.resetHistory();
            const view = { getDeployChunksForAssembly: h.db.getDeployChunksForAssembly };
            h.ctx.indexerDb = { apiView: sinon.stub().returns(view) };
            h.ctx.gasTokenPresent = sinon.stub().resolves(true);
            const quote = await pricing.staticProtocolFee.call(h.ctx, 'DEPLOY', [format, HASH], 100, assemblerData().SOURCE);
            const sourceFee = h.indexer.util.bcmul(sourceGas(CODE), h.indexer.config.GAS_PRICE, 8);
            const fullFee = h.indexer.util.bcadd(h.indexer.util.bcadd('1', byteFee(h), 8), sourceFee, 8);
            assert.strictEqual(String(quote.xchainFee), String(fullFee));
            assert.strictEqual(quote.sourceGas, sourceGas(CODE));
            assert.strictEqual(h.db.getDeployChunksForAssembly.firstCall.args[0], assemblerData().SOURCE);
            assert.strictEqual(h.db.getDeployChunksForAssembly.firstCall.args[1], HASH);
            assert.strictEqual((await assemble(h)).STATUS, 'valid');
            assert.strictEqual(String(debits(h)[0][1]), String(quote.xchainFee));
            assert.strictEqual(h.db.createContractExecution.firstCall.args[0].GAS_USED, quote.gasCost);
        });
    }

    it('quotes source but no byte supplement below chunk activation', async function () {
        const h = harness(false);
        h.ctx.indexerDb = { apiView: () => ({ getDeployChunksForAssembly: h.db.getDeployChunksForAssembly }) };
        h.ctx.gasTokenPresent = sinon.stub().resolves(true);
        const quote = await pricing.staticProtocolFee.call(h.ctx, 'DEPLOY', ['2', HASH], 100, assemblerData().SOURCE);
        assert.strictEqual(String(quote.xchainFee),
            String(h.indexer.util.bcadd('1', h.indexer.util.bcmul(sourceGas(CODE), h.indexer.config.GAS_PRICE, 8), 8)));
        assert.strictEqual(quote.sourceGas, sourceGas(CODE));
        assert.strictEqual(h.db.getDeployChunksForAssembly.callCount, 1);
    });

    it('refuses an activated chunk quote without a source instead of quoting too little', async function () {
        const h = harness();
        h.ctx.gasTokenPresent = sinon.stub().resolves(true);
        assert.strictEqual(await pricing.staticProtocolFee.call(h.ctx, 'DEPLOY', ['2', HASH], 100), null);
        assert.strictEqual(h.db.getDeployChunksForAssembly.callCount, 0);
    });

    it('quotes an incomplete native group at its pending base fee', async function () {
        const h = harness(true, { chunkRows: [] });
        h.ctx.indexerDb = { apiView: () => ({ getDeployChunksForAssembly: h.db.getDeployChunksForAssembly }) };
        h.ctx.gasTokenPresent = sinon.stub().resolves(true);
        const quote = await pricing.staticProtocolFee.call(h.ctx, 'DEPLOY', ['3', HASH], 100, assemblerData().SOURCE, 'native');
        assert.strictEqual(String(quote.xchainFee), '1');
    });

    it('refuses to price corrupted stored chunks', async function () {
        const h = harness(true, { chunkRows: [carrierChunk({ code_part: 'eA==' })] });
        h.ctx.indexerDb = { apiView: () => ({ getDeployChunksForAssembly: h.db.getDeployChunksForAssembly }) };
        h.ctx.gasTokenPresent = sinon.stub().resolves(true);
        assert.deepStrictEqual(await pricing.staticProtocolFee.call(h.ctx, 'DEPLOY', ['2', HASH], 100, assemblerData().SOURCE),
            { error: 'invalid: CODE_HASH (assembly mismatch)' });
    });

    it('charges deferred decoded bytes plus constructor gas without charging the base twice', async function () {
        const h = harness(true, { chunkRows: [carrierChunk()], pendingAssembler: assemblerRow(), ctorGas: 5000 });
        persistMarkers(h);
        await h.handler.parse(['4', HASH, '0', '1', B64], carrierData(), null);
        assert.strictEqual(h.db.createContractExecution.firstCall.args[0].GAS_USED, 5580);
        assert.strictEqual(String(debits(h)[1][1]), '0.0558');
        assert.strictEqual((await assemble(h, { ACTION_INDEX: 1000 })).STATUS,
            'invalid: CODE_HASH (chunk group consumed)');
    });

    it('buys the deferred constructor ceiling from the balance left after decoded bytes', async function () {
        const h = harness(true, { balance: '1.01', chunkRows: [carrierChunk()], pendingAssembler: assemblerRow() });
        await h.handler.parse(['4', HASH, '0', '1', B64], carrierData(), null);
        assert.strictEqual(h.db.createContract.firstCall.args[0].STATUS, 'valid');
        assert.strictEqual(h.ctx.vm.validateSyntax.callCount, 1);
        assert.strictEqual(h.ctx.vm.execute.lastCall.args[0].gasCeiling, 99620);
        assert.strictEqual(debits(h).length, 2);
    });

    it('preserves replay, base-only pricing and marker bytes below activation', async function () {
        const h = harness(false);
        persistMarkers(h);
        for(const action of [700, 800]) assert.strictEqual((await assemble(h, { ACTION_INDEX: action })).STATUS, 'valid');
        assert.strictEqual(h.db.doQuery.callCount, 0);
        assert.strictEqual(h.db.createContractExecution.firstCall.args[0].ASSEMBLER_ACTION_INDEX, null);
        assert.strictEqual(h.db.createContractExecution.firstCall.args[0].GAS_USED, 100000);
        assert.strictEqual(String(debits(h)[0][1]), '1');
    });

    it('preserves lint verdict and the untouched balance projection below activation', async function () {
        const h = harness(false, { balance: '0' });
        const debit = sinon.spy(h.indexer.util, 'debitBalances');
        h.ctx.vm.validateSyntax.returns({ valid: false, error: 'bad syntax' });
        assert.strictEqual((await assemble(h)).STATUS, 'invalid: CODE_ENCODING (bad syntax)');
        assert.strictEqual(debit.callCount, 0);
        assert.deepStrictEqual(await h.db.getAddressBalances(), { 1: '0' });
        assert.deepStrictEqual(debits(h), []);
    });

    it('preserves funded lint rejection without an in-memory debit below activation', async function () {
        const h = harness(false);
        const debit = sinon.spy(h.indexer.util, 'debitBalances');
        h.ctx.vm.validateSyntax.returns({ valid: false, error: 'bad syntax' });
        await assemble(h);
        assert.strictEqual(debit.callCount, 0);
        assert.deepStrictEqual(await h.db.getAddressBalances(), { 1: '1000' });
        assert.deepStrictEqual(debits(h), []);
    });

    it('preserves executor failure before balance reads below activation', async function () {
        const h = harness(false, { balance: '0' });
        h.ctx.vm = null;
        await assert.rejects(assemble(h), { code: 'EXECUTOR_UNAVAILABLE' });
        assert.strictEqual(h.db.getAddressBalances.callCount, 0);
    });

    for(const active of [false, true]){
        it('orders inline balance debits around VM admission with activation=' + active, async function () {
            const h = harness(active);
            const debit = sinon.spy(h.indexer.util, 'debitBalances');
            const data = assemblerData({ FORMAT: 0 });
            await h.handler.parse(['0', B64, '100000', 'x'], data, null);
            assert.strictEqual(data.STATUS, 'valid');
            assert.strictEqual(debit.calledBefore(h.ctx.vm.validateSyntax), active);
            assert.strictEqual(debit.calledBefore(h.ctx.vm.readManifest), active);
            assert.strictEqual(debit.callCount, 1);
            const inlineGas = h.indexer.util.vmGasCost(h.indexer.config.GAS_SCHEDULE,
                'DEPLOY_INLINE', Buffer.byteLength(CODE)) + sourceGas(CODE);
            assert.strictEqual(String((await h.db.getAddressBalances())[1]),
                String(h.indexer.util.bcsub('1000',
                    h.indexer.util.bcmul(inlineGas, h.indexer.config.GAS_PRICE, 8), 8)));
        });

        it('orders manifest and fee failures with activation=' + active, async function () {
            const h = harness(active, { balance: '0' });
            h.ctx.vm.readManifest.resolves({ success: false, error: 'bad manifest' });
            const data = await assemble(h);
            assert.strictEqual(data.STATUS, active ? 'invalid: insufficient funds (GAS)' : 'invalid: CONTRACT_MANIFEST (manifest read failed)');
            assert.strictEqual(h.ctx.vm.readManifest.callCount, active ? 0 : 1);
            assert.deepStrictEqual(await h.db.getAddressBalances(), { 1: '0' });
        });
    }

    it('preserves the consumption marker when the constructor deletes a failed contract', async function () {
        const h = harness();
        persistMarkers(h);
        h.ctx.vm.execute.resolves({ success: false, error: 'out_of_gas', gasUsed: 1, emittedActions: [] });
        await assemble(h);
        assert.strictEqual(h.db.deleteContract.callCount, 1);
        assert.strictEqual(h.db.createContractExecution.firstCall.args[0].ASSEMBLER_ACTION_INDEX, 10);
        assert.strictEqual((await assemble(h, { ACTION_INDEX: 800 })).STATUS, 'invalid: CODE_HASH (chunk group consumed)');
    });

    it('keeps native base-only deployments valid without GAS below activation', async function () {
        const h = harness(false, { balance: '0' });
        native(h);
        assert.strictEqual((await assemble(h, { BATCH_FEE_LEDGER: { nativeFeeConsumed: '0' } })).STATUS, 'valid');
        assert.deepStrictEqual(debits(h), []);
    });
});
