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
 * A chunked contract whose assembler confirms before its last chunk, through whole blocks
 * on a real MariaDB. Paid in native coin with a constructor it is refused, and the blocks
 * hash the same whatever price rows a node holds. Every other such group deploys, also when
 * all of its pieces sit in one block.
 *
 * Self-skips when TEST_DB_PASS is unset, matching the other DB-backed files here.
 * Run it with bin/run-db-tiers.sh.
 */

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const crypto = require('crypto');
const sinon  = require('sinon');

const { decoderQuery, indexerQuery, createDatabases, createDecoderSchema,
        resetDecoderDb, resetIndexerDb, closeAll } = require('./setup/db-connection');
const DecoderSeeder = require('./setup/decoder-seeder');
const { initIndexer, processBlocks, destroyIndexer, destroyFileIndexers } = require('./setup/indexer-launcher');
const { seedGas } = require('./setup/gas-seeder');
const { assertHashChain } = require('./setup/assertion-helpers');
const gateRegistry = require('../../src/consensus/gate_registry');

const OWNER   = 'msK1rsgNVFPM4cR3X5rngczTKa6EtT4WKD';
const T0      = 1700000000;
const FIRST   = 99;
const PENDING = 'pending: CODE_HASH (awaiting chunks)';
const REFUSED = 'invalid: CODE_HASH (native-paid constructor needs every chunk first)';
const DUPLICATE = 'invalid: CODE_HASH (duplicate pending)';
const BUDGET_GATE = 'vm_allocation_meter_activation.VM_ALLOCATION_METER_ACTIVATION';

const META = "meta:{name:'Pieces',description:'A contract sent in pieces.',version:'1.0.0'}";
const groupOf = (body) => {
    const code = 'module.exports={' + META + ',' + body + '};';
    const b64  = Buffer.from(code, 'utf8').toString('base64');
    const cut  = Math.ceil(b64.length / 2);
    const hash = crypto.createHash('sha256').update(code).digest('hex');
    const part = (i) => 'DEPLOY|4|' + hash + '|' + i + '|2|' + (i ? b64.slice(cut) : b64.slice(0, cut));
    return { first: part(0), last: part(1), assemble: (params = '') => 'DEPLOY|2|' + hash + '|100000|' + params };
};
const PLAIN = groupOf("run:function(x){x.state.set('ran','1');}");
const START = groupOf("initialize:function(x){x.state.set('made','1');}");

let seeder, indexer, height, coinAddress;

const inCoin = (data) => ({ source: OWNER, data, outputs: [{ destination: coinAddress, amount: '4.00000000' }] });
const wire   = (tx) => (typeof tx === 'string' ? { source: OWNER, data: tx } : tx);
async function block(...txs){
    height++;
    await seeder.seedBlock(height, T0 + height * 600, txs.map(wire));
    await processBlocks(indexer);
}
// One finalized round for both pairs, landed at the given time.
async function price(round, value, atHeight, landed){
    for(const pair of ['BTC/USD', 'XCHAIN/USD'])
        await indexerQuery(`INSERT INTO price_snapshots (round_number, coin_pair, price, reference_block, block_timestamp,
            validator_count, consensus_proof, status, batch_block_time) VALUES (?, ?, ?, ?, ?, 5, '[]', 'finalized', ?)`,
        [round, pair, pair === 'BTC/USD' ? '1' : value, atHeight, landed, landed]);
}
const deployments = async () => (await indexerQuery(
    `SELECT c.action_index, s.status, ce.assembler_action_index AS assembler, ce.gas_used, ce.fee_payment_mode AS mode
     FROM contracts c JOIN index_statuses s ON s.id = c.status_id
     JOIN contract_executions ce ON ce.action_index = c.action_index ORDER BY c.action_index`));
const statuses = async () => (await deployments()).map(r => r.status);
const states   = async () => Number((await indexerQuery('SELECT COUNT(*) AS n FROM contract_state'))[0].n);
const hashes   = async () => (await indexerQuery(
    `SELECT b.block_index, l.hash AS ledger, a.hash AS actions, c.hash AS contracts, s.hash AS state FROM blocks b
     JOIN index_transactions l ON l.id = b.ledger_hash_id JOIN index_transactions a ON a.id = b.actions_hash_id
     JOIN index_transactions c ON c.id = b.contract_hash_id JOIN index_transactions s ON s.id = b.state_hash_id
     ORDER BY b.block_index`)).map(r => [Number(r.block_index), r.ledger, r.actions, r.contracts, r.state].join(' '));

async function begin(){
    await resetDecoderDb();
    await resetIndexerDb();
    seeder = new DecoderSeeder(decoderQuery);
    height = FIRST;
    await seedGas(seeder, { blockIndex: FIRST, addresses: [OWNER] });
    if(indexer) await destroyIndexer(indexer);
    indexer = await initIndexer();
    coinAddress = indexer.config.ADDRESS.FEE_DESTINATION;
    await processBlocks(indexer);
    await price(7, '1', FIRST, T0 + FIRST * 600);
}
// Below the heights at which a constructor's gas is bought, the rest of the release stays on.
function belowTheBudgetHeight(){
    const live = gateRegistry.activeAt.bind(gateRegistry);
    sinon.stub(gateRegistry, 'activeAt').callsFake((key, ...args) => key !== BUDGET_GATE && live(key, ...args));
}

describe('a chunked contract assembled before its last chunk, through whole blocks @integration', function () {
    this.timeout(300000);

    before(async function () {
        if (process.env.TEST_DB_PASS === undefined) return this.skip();
        require('xchain-vm');
        await createDatabases(__filename);
        await createDecoderSchema();
    });
    beforeEach(begin);
    afterEach(async function () {
        sinon.restore();
        if (indexer) await destroyIndexer(indexer);
        indexer = null;
    });
    after(async function () {
        if (process.env.TEST_DB_PASS === undefined) return;
        await destroyFileIndexers(__filename);
        await closeAll();
    });

    for (const [when, prepare] of [['below', belowTheBudgetHeight], ['from', () => {}]]) {
        describe('all pieces in one block, ' + when + ' the constructor budget height', function () {
            beforeEach(prepare);

            it('deploys a group paid in XCHAIN and runs its constructor', async function () {
                await block(START.first, START.assemble(), START.last);
                const rows = await deployments();
                assert.deepStrictEqual(rows.map(r => r.status), [PENDING, 'valid']);
                assert.strictEqual(Number(rows[1].assembler), Number(rows[0].action_index));
                assert.strictEqual(await states(), 1);
                await assertHashChain(indexerQuery);
            });

            it('deploys a group paid in native coin that has no constructor', async function () {
                await block(PLAIN.first, inCoin(PLAIN.assemble()), PLAIN.last);
                const rows = await deployments();
                assert.deepStrictEqual(rows.map(r => r.status), [PENDING, 'valid']);
                assert.strictEqual(Number(rows[1].mode), 1);
            });

            for (const [paid, assemble] of [['XCHAIN', () => PLAIN.assemble()], ['native coin', () => inCoin(PLAIN.assemble())]]) {
                it('refuses a second assembler paid in ' + paid + ' in the block of the first', async function () {
                    await block(PLAIN.first, assemble(), assemble());
                    assert.deepStrictEqual(await statuses(), [PENDING, DUPLICATE]);
                    await block(PLAIN.last);
                    const rows = await deployments();
                    assert.deepStrictEqual(rows.map(r => r.status), [PENDING, DUPLICATE, 'valid']);
                    assert.strictEqual(Number(rows[2].assembler), Number(rows[0].action_index));
                    await assertHashChain(indexerQuery);
                });
            }
        });
    }

    it('runs a native-paid constructor at the last chunk below the constructor budget height', async function () {
        belowTheBudgetHeight();
        await block(START.first, inCoin(START.assemble('x')));
        await block(START.last);
        assert.deepStrictEqual(await statuses(), [PENDING, 'valid']);
        assert.strictEqual(await states(), 1);
    });

    it('refuses a native-paid constructor at the last chunk and leaves nothing else behind', async function () {
        await block(START.first, inCoin(START.assemble()));
        const credits = await indexerQuery('SELECT COUNT(*) AS n FROM credits');
        await block(START.last);
        const [pending, refused] = await deployments();
        assert.deepStrictEqual([pending.status, refused.status], [PENDING, REFUSED]);
        assert.strictEqual(Number(refused.gas_used), 0);
        assert.strictEqual(await states(), 0);
        const derived = await indexerQuery("SELECT COUNT(*) AS n FROM index_addresses WHERE address = ?", ['C:BTC:' + refused.action_index]);
        assert.strictEqual(Number(derived[0].n), 0);
        assert.deepStrictEqual(await indexerQuery('SELECT COUNT(*) AS n FROM credits'), credits);
        await block(START.first);
        await assertHashChain(indexerQuery);
        assert.strictEqual((await deployments()).length, 2, 'a chunk sent again completes nothing');
    });

    for (const [name, order] of [
        ['with the last chunk in a later block', async () => { await block(START.first, inCoin(START.assemble('x'))); await block(START.last); }],
        ['with every piece in one block', async () => { await block(inCoin(START.assemble('x')), START.first, START.last); }],
    ]) {
        it('refuses a native-paid assembler with parameters at once and keeps the chunks usable, ' + name, async function () {
            await order();
            assert.deepStrictEqual(await statuses(), [REFUSED]);
            await block(inCoin(START.assemble('x')));
            assert.deepStrictEqual(await statuses(), [REFUSED, 'valid']);
            assert.strictEqual(await states(), 1);
        });
    }

    // Each case changes what a node's price store says after the assembler's block committed.
    const LATER = [
        ['has lost the price rounds', () => indexerQuery('DELETE FROM price_snapshots')],
        ['holds the round as disputed', () => indexerQuery("UPDATE price_snapshots SET status = 'disputed'")],
        ['has learned another round for that height', () => price(8, '2', FIRST + 1, T0 + (FIRST + 1) * 600)],
        ['has lost the landing times', () => indexerQuery('UPDATE price_snapshots SET batch_block_time = 0')],
    ];
    const run = async (change) => {
        await begin();
        await block(START.first, inCoin(START.assemble()));
        await change();
        await block(START.last);
        await block('SEND|0|XCHAIN|1|mjifPngDYQ6HHPNQdGk1kQuFkJWEiQksQp|after');
        return { hashes: await hashes(), statuses: await statuses() };
    };
    for (const [name, change] of LATER) {
        it('hashes the same blocks on a node that ' + name, async function () {
            const whole = await run(async () => {});
            const other = await run(change);
            assert.deepStrictEqual(whole.statuses, [PENDING, REFUSED]);
            assert.deepStrictEqual(other, whole);
        });
    }

    it('gives the same answer where the chain stamp runs ahead of the protocol time', async function () {
        const live = indexer.decoderDb.getBlockTime.bind(indexer.decoderDb);
        indexer.decoderDb.getBlockTime = async (h) => await live(h) - 1500;
        await price(8, '2', FIRST + 1, T0 + (FIRST + 1) * 600 - 900);
        await block(START.first, inCoin(START.assemble()));
        await block(START.last);
        assert.deepStrictEqual(await statuses(), [PENDING, REFUSED]);
    });

    it('repeats the same blocks after a rollback behind the refusal and behind the assembler', async function () {
        await block(START.first, inCoin(START.assemble()));
        await block(START.last);
        const before = await hashes();
        for (const from of [height, height - 1]) {
            await indexer.rollback.rollback(from);
            assert.strictEqual((await hashes()).length, before.length - (height - from + 1));
            await processBlocks(indexer);
            assert.deepStrictEqual(await hashes(), before);
            assert.deepStrictEqual(await statuses(), [PENDING, REFUSED]);
        }
    });
});
