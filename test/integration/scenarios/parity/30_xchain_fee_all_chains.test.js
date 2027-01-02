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
 *
 * Integration: the protocol fee paid from an XCHAIN balance off Bitcoin, over the real
 * block passes and a real MariaDB. The activation height is moved to the middle of each
 * run, so every case shows the refusal below it and the charge from it on.
 *
 * Run with TEST_DB_* pointing at a disposable MariaDB and XCHAIN_DECODER_SQL_PATH set:
 *   npx mocha --no-config --exit test/integration/scenarios/parity/30_xchain_fee_all_chains.test.js
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const { decoderQuery, indexerQuery, createDatabases, createDecoderSchema, closeAll } = require('../../setup/db-connection');
const { withCoin, processBlocks } = require('../../setup/multi-chain');
const { seedGas, registerSystemGas } = require('../../setup/gas-seeder');
const { destroyFileIndexers } = require('../../setup/indexer-launcher');
const { readHashChain, assertHashChainsEqual, captureDbState, assertCapturedStatesEqual } = require('../../setup/equivalence');
const { registry } = require('../../../../src/consensus/gate_registry.js');
const lane = require('../../../../src/consensus/xchain_fee_lane.js');

const A1    = 'mpAEYsk8fhxph1f8P9k7nYxfixstUr6LV9';
const A2    = 'mgNErQKtZ6V6ZZLrbdmtLBd5bHJzBDDC3L';
const POOR  = 'mq7tVfobimRUPxPNnyd5mKn11SVmTiLxtu';
const T     = 1700000000;
const START = 103;
const NEEDS_COIN = 'invalid: insufficient fee (native coin output required)';
const NO_FUNDS   = 'invalid: insufficient funds (FEE)';
const COUNTER = "module.exports={ meta:{ name:'Counter', description:'Counts calls.', version:'1.0.0' }," +
    " bump:function(){ xchain.state.set('n', '1'); return {}; } };";
const ALLOW = "module.exports={ meta:{ name:'Allow Guard', description:'Permits every gated transfer.'," +
    " version:'1.0.0' }, guard:function(){ return {}; } };";
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

// Move the regtest activation to `height` for one run, over whatever overlay the registry has.
async function startingAt(height, fn){
    const before = registry.getReadOverlay();
    registry.setReadOverlay((key, value) => {
        const read = before ? before(key, value) : value;
        return key === lane.GATE ? Object.assign({}, read, { regtest: height }) : read;
    });
    try { return await fn(); } finally { registry.setReadOverlay(before || ((key, value) => value)); }
}

const rowsOf = (sql, args) => indexerQuery(sql, args || []);

async function balance(address, tick = 'XCHAIN'){
    const rows = await rowsOf(`SELECT b.amount FROM balances b
        JOIN index_addresses a ON a.id = b.address_id JOIN index_tickers t ON t.id = b.tick_id
        WHERE a.address = ? AND t.tick = ?`, [address, tick]);
    return rows.length ? Number(rows[0].amount) : 0;
}

async function supply(tick = 'XCHAIN'){
    const rows = await rowsOf(`SELECT k.supply FROM tokens k JOIN index_tickers t ON t.id = k.tick_id
        WHERE t.tick = ?`, [tick]);
    return rows.length ? Number(rows[0].supply) : null;
}

// Every recorded status of one action table, in action order.
async function statuses(table){
    return (await rowsOf(`SELECT s.status FROM \`${table}\` x JOIN index_statuses s ON s.id = x.status_id
        ORDER BY x.action_index`)).map((row) => String(row.status));
}

async function contractIndex(code){
    const hash = crypto.createHash('sha256').update(code).digest('hex');
    const rows = await rowsOf('SELECT action_index FROM contracts WHERE code_hash = ?', [hash]);
    assert.strictEqual(rows.length, 1, 'the contract deployed');
    return Number(rows[0].action_index);
}

describe('the XCHAIN fee lane on every chain @regression', function(){
    this.timeout(120000);

    before(async () => { await createDatabases(__filename); await createDecoderSchema(); });
    after(async () => { await destroyFileIndexers(__filename); await closeAll(); });

    // Seed gas at 99, then one block per entry of `blocks` from 100 on.
    const run = (coin, opts, blocks, check) => startingAt(START, () => withCoin(coin, 'regtest', async (ctx) => {
        if(opts.gas) await seedGas(ctx.seeder, { addresses: opts.gas, amount: opts.amount || '100' });
        else await ctx.seeder.seedBlock(99, T - 1000, []);
        let height = 100;
        for(const block of blocks){
            await ctx.seeder.seedBlock(height, T + height, typeof block === 'function' ? await block(ctx) : block);
            await processBlocks(ctx.indexer);
            height++;
        }
        const address = ctx.indexer.config.ADDRESS;
        return check(Object.assign(ctx, { burn: address.BURN, donate: address.DONATE1 }));
    }));

    it('DOGE refuses a fee without a coin output below the height and charges XCHAIN from it on', async function(){
        const issue = (tick) => [{ source: A1, data: `ISSUE|0|${tick}|1000|100|0|x` }];
        await run('DOGE', { gas: [A1] }, [[], issue('BELOWA'), issue('BELOWB'), issue('ATHEIGHT')], async ({ burn, donate }) => {
            assert.deepStrictEqual((await statuses('issues')).slice(1), [NEEDS_COIN, NEEDS_COIN, 'valid']);
            assert.strictEqual(await balance(A1), 99);
            assert.strictEqual(await balance(donate), 1, 'preference 2 donates, as on BTC');
            assert.strictEqual(await balance(burn), 0);
            assert.strictEqual(await supply(), 100);
        });
    });

    it('DOGE credits a destroyed fee to the burn address and keeps the supply', async function(){
        await run('DOGE', { gas: [A1] }, [
            [{ source: A1, data: 'ADDRESS|0|1|0|1|' }], [], [],
            [{ source: A1, data: 'ISSUE|0|BURNER|1000|100|0|x' }],
        ], async ({ burn, donate }) => {
            assert.strictEqual(await balance(A1), 99);
            assert.strictEqual(await balance(burn), 1);
            assert.strictEqual(await balance(donate), 0);
            assert.strictEqual(await supply(), 100);
        });
    });

    it('BTC keeps destroying: the same fee lowers the supply and credits nobody', async function(){
        await run('BTC', { gas: [A1] }, [
            [{ source: A1, data: 'ADDRESS|0|1|0|1|' }], [], [],
            [{ source: A1, data: 'ISSUE|0|BURNER|1000|100|0|x' }],
        ], async ({ burn }) => {
            assert.strictEqual(await balance(A1), 99);
            assert.strictEqual(await balance(burn), 0);
            assert.strictEqual(await supply(), 99);
        });
    });

    it('LTC, where XCHAIN does not exist, still asks for the coin output on both sides', async function(){
        const issue = (tick) => [{ source: A1, data: `ISSUE|0|${tick}|1000|100|0|x` }];
        await run('LTC', {}, [issue('LTCA'), [], [], issue('LTCB'),
            [{ source: A1, data: 'BATCH|0|ISSUE|0|LTCC|1000|100|0|x;LIST|0|2||mine' }]], async () => {
            assert.deepStrictEqual(await statuses('batches'), ['valid'], 'the refusal is told per command, not as missing gas');
            assert.deepStrictEqual(await statuses('issues'), [NEEDS_COIN, NEEDS_COIN, NEEDS_COIN]);
        });
    });

    it('an address without XCHAIN is told its balance is short', async function(){
        await run('DOGE', { gas: [A1] }, [[], [], [], [{ source: POOR, data: 'ISSUE|0|NOGAS|1000|100|0|x' }]],
            async () => assert.deepStrictEqual((await statuses('issues')).slice(1), [NO_FUNDS]));
    });

    it('a BATCH pays each command from the shrinking balance', async function(){
        await run('DOGE', { gas: [A1], amount: '2.25' }, [[], [], [],
            [{ source: A1, data: 'ISSUE|0|BATP|1000|100|0|x' }],
            [{ source: A1, data: 'BATCH|0|ISSUE|0|BATP.A|1000|100|0|x;ISSUE|0|BATP.B|1000|100|0|x;ISSUE|0|BATP.C|1000|100|0|x' }],
        ], async ({ donate }) => {
            assert.deepStrictEqual((await statuses('issues')).slice(1), ['valid', 'valid', 'valid', NO_FUNDS]);
            assert.strictEqual(await balance(A1), 0.25);
            assert.strictEqual(await balance(donate), 2);
        });
    });

    it('a coin output wins over an XCHAIN balance on both sides of the height', async function(){
        const paid = (tick) => async ({ indexer }) => {
            indexer.indexerDb.getLatestPrice = async (pair) =>
                ({ price: pair === 'XCHAIN/USD' ? '1.00000000' : '0.10000000', roundNumber: 7, block_timestamp: T });
            return [{ source: A1, data: `ISSUE|0|${tick}|1000|100|0|x`,
                outputs: [{ destination: indexer.config.ADDRESS.FEE_DESTINATION, amount: '10' }] }];
        };
        await run('DOGE', { gas: [A1] }, [[], paid('COINA'), paid('COINB'), paid('COINC')], async () => {
            assert.deepStrictEqual((await statuses('issues')).slice(1), ['valid', 'valid', 'valid']);
            assert.strictEqual(await balance(A1), 100);
        });
    });

    it('the preflight in XCHAIN mode answers what the next block will book', async function(){
        const ask = async ({ indexer }, source) => {
            const { valid, status, feeMode, feeAffordable } = await indexer.actions.computePreflight(
                { action: 'ISSUE', params: '0|ASKED|1000|100|0|x', source, feeMode: 'xchain' });
            return { valid, status, feeMode, feeAffordable };
        };
        const refused = { valid: false, status: NEEDS_COIN, feeMode: 'xchain' };
        await run('DOGE', { gas: [A1] }, [[], []], async (ctx) => {
            const { valid, status, feeMode } = await ask(ctx, A1);
            assert.deepStrictEqual({ valid, status, feeMode }, refused, 'below the height');
        });
        await run('DOGE', { gas: [A1] }, [[], [], [], []], async (ctx) => {
            assert.deepStrictEqual(await ask(ctx, A1), { valid: true, status: 'valid', feeMode: 'xchain', feeAffordable: true });
            // A refused run stages no fee, so the balance is not judged beside it
            assert.deepStrictEqual(await ask(ctx, POOR), { valid: false, status: NO_FUNDS, feeMode: 'xchain', feeAffordable: null });
        });
        await run('BTC', { gas: [A1] }, [[], [], [], []], async (ctx) => assert.deepStrictEqual(await ask(ctx, POOR),
            { valid: false, status: NO_FUNDS, feeMode: 'xchain', feeAffordable: null }, 'the same answer as on BTC'));
        await run('LTC', {}, [[], [], [], []], async (ctx) => {
            const { valid, status, feeMode } = await ask(ctx, A1);
            assert.deepStrictEqual({ valid, status, feeMode }, refused, 'no XCHAIN on the chain');
        });
    });

    it('a rollback across the height leaves the same state as a node that never saw the branch', async function(){
        const issue = (tick) => [{ source: A1, data: `ISSUE|0|${tick}|1000|100|0|x` }];
        const blocks = [[{ source: A1, data: 'ADDRESS|0|1|0|1|' }], [], issue('BEFOREIT'), issue('ONHEIGHT'), issue('AFTERIT')];
        const read = async ({ burn }) => ({ chain: await readHashChain(indexerQuery), burned: await balance(burn), payer: await balance(A1),
            state: await captureDbState(indexerQuery, { mode: 'content' }) });
        const fresh = await run('DOGE', { gas: [A1] }, blocks, read);
        const rolled = await run('DOGE', { gas: [A1] }, blocks, async (ctx) => {
            for(const table of ['transactions', 'blocks'])
                await decoderQuery(`DELETE FROM ${table} WHERE block_index >= 102`);
            await ctx.seeder.seedReorgEvent([102, 103, 104]);
            for(let i = 2; i < blocks.length; i++)
                await ctx.seeder.seedBlock(100 + i, T + 100 + i, blocks[i].map((tx) =>
                    Object.assign({ txHash: ctx.seeder.generateTxHash(i) }, tx)));
            await processBlocks(ctx.indexer);
            return read(ctx);
        });
        assert.deepStrictEqual([fresh.burned, fresh.payer], [2, 98]);
        assert.deepStrictEqual([rolled.burned, rolled.payer], [2, 98]);
        assertHashChainsEqual(rolled.chain, fresh.chain, 'rolled back', 'fresh');
        // The reorg itself leaves its event, its generation and that event's status word behind
        assertCapturedStatesEqual(rolled.state, fresh.state, { labelA: 'rolled back', labelB: 'fresh',
            ignoreTables: ['events', 'push_generations', 'index_statuses'] });
    });

    it('an AIRDROP charges its legs from the XCHAIN balance', async function(){
        await run('DOGE', { gas: [A1] }, [[], [], [],
            [{ source: A1, data: 'ISSUE|0|DROP|1000|1000|0|x|1000' }, { source: A1, data: `LIST|0|2||${A2}|${POOR}` }],
            async () => {
                const list = Number((await rowsOf('SELECT MAX(action_index) AS n FROM lists'))[0].n);
                return [{ source: A1, data: `AIRDROP|2|DROP|1|${list}|DROP|2|${list}` }];
            },
        ], async () => {
            const fees = await rowsOf(`SELECT f.amount FROM fees f JOIN actions a ON a.action_index = f.action_index
                JOIN index_actions n ON n.id = a.action_id WHERE n.action = 'AIRDROP'`);
            assert.strictEqual(await balance(A2, 'DROP'), 3);
            assert.ok(fees.length >= 1 && fees.every((row) => Number(row.amount) > 0));
            assert.strictEqual(await supply(), 100);
        });
    });

    it('an AIRDROP of a payer who destroys fees credits the burn address', async function(){
        await run('DOGE', { gas: [A1] }, [[{ source: A1, data: 'ADDRESS|0|1|0|1|' }], [], [],
            [{ source: A1, data: 'ISSUE|0|DROP|1000|1000|0|x|1000' }, { source: A1, data: `LIST|0|2||${A2}|${POOR}` }],
            async () => {
                const list = Number((await rowsOf('SELECT MAX(action_index) AS n FROM lists'))[0].n);
                return [{ source: A1, data: `AIRDROP|2|DROP|1|${list}|DROP|2|${list}` }];
            },
        ], async ({ burn, donate }) => {
            const fees = await rowsOf('SELECT amount FROM fees');
            const paid = fees.reduce((sum, row) => sum + Number(row.amount), 0);
            assert.strictEqual(await balance(A2, 'DROP'), 3);
            assert.ok(paid > 1, 'the airdrop paid on top of the issue');
            assert.strictEqual(await balance(burn), Number(paid.toFixed(8)));
            assert.strictEqual(await balance(donate), 0);
            assert.strictEqual(await supply(), 100);
        });
    });

    // From the first bridged XCHAIN on, fees follow with no height of their own; a guarded SEND never stops.
    for(const name of ['LTC', 'DOGE']) it(`${name} opens by itself once XCHAIN is bridged there`, async function(){
        const BARE = 'mvuKWKvgzrkxh8QgNZ91vMBZUKN5BFYmo3';
        const issue = (tick) => ({ source: A1, data: `ISSUE|0|${tick}|1000|100|0|x` });
        const sends = [POOR, BARE].map((source) => ({ source, data: `SEND|0|GATED|5|${A2}|x` }));
        const paying = (indexer, source, data) => ({ source, data, outputs: [{ destination: indexer.config.ADDRESS.FEE_DESTINATION, amount: '10' }] });
        const coinPaid = (data) => ({ indexer }) => {
            indexer.indexerDb.getLatestPrice = async (pair) =>
                ({ price: pair === 'XCHAIN/USD' ? '1.00000000' : '0.10000000', roundNumber: 7, block_timestamp: T });
            return data.map((entry) => paying(indexer, A1, entry));
        };
        // Beside the free SENDs, one guarded AIRDROP whose fee is paid in coin by the holder without XCHAIN
        const drop = ({ indexer }, list) => paying(indexer, BARE, `AIRDROP|0|GATED|1|${list}|x`);
        let list;
        await run(name, {}, [[], [], [],
            coinPaid(['ISSUE|0|GATED|1000|1000|0|x|1000', `DEPLOY|0|${b64(ALLOW)}|300000|`, `LIST|0|2||${A1}|${A2}`]),
            async () => [...[POOR, BARE].map((to) => ({ source: A1, data: `SEND|0|GATED|100|${to}|x` })),
                { source: A1, data: `ISSUE|6|GATED|${await contractIndex(ALLOW)}|transfer|0|0|bind` }],
            async (ctx) => {
                list = Number((await rowsOf('SELECT MAX(action_index) AS n FROM lists'))[0].n);
                registerSystemGas(105, { addresses: [A1, POOR], amount: '1.5' });
                return [issue('SAMEBLK'), ...sends, drop(ctx, list)];
            },
            (ctx) => [issue('NEXTBLK'), ...sends, drop(ctx, list)],
        ], async ({ donate, burn }) => {
            // The binding ISSUE costs nothing; the row after SAMEBLK is the XCHAIN token, created at the end of the block
            assert.deepStrictEqual((await statuses('issues')).slice(-3), [NEEDS_COIN, 'valid', 'valid']);
            assert.deepStrictEqual((await statuses('sends')).slice(-4), Array(4).fill('valid'), 'no guarded SEND stops');
            assert.deepStrictEqual(await statuses('airdrops'), ['valid', 'valid']);
            assert.strictEqual(await balance(POOR, 'GATED'), 90);
            assert.strictEqual(await balance(BARE, 'GATED'), 86);
            assert.deepStrictEqual([await balance(A1), await balance(donate), await balance(BARE)], [0.5, 1, 0]);
            const burned = await balance(burn);
            assert.ok(burned > 0 && burned < 0.01, 'one metered guard run, by the holder who had 1.5');
            assert.strictEqual(Number((await balance(POOR) + burned).toFixed(8)), 1.5);
            assert.strictEqual(await supply(), 3);
        });
    });

    it('going home with every unit is refused for the fee, and with the fee kept back it settles', async function(){
        await run('DOGE', { gas: [A1, A2], amount: '10' }, [[], [], [],
            [{ source: A1, data: `XBRIDGE|1|${A1}|10|all` }, { source: A2, data: `XBRIDGE|1|${A2}|9|most` }],
        ], async () => {
            assert.deepStrictEqual((await statuses('xbridges')).slice(-2), [NO_FUNDS, 'valid']);
            assert.strictEqual(await balance(A1), 10);
            const left = await balance(A2);
            assert.ok(left > 0 && left < 1, 'the kept unit paid the fee');
        });
    });

    it('DEPLOY and EXECUTE on DOGE pay their gas to the burn address', async function(){
        await run('DOGE', { gas: [A1] }, [[], [], [],
            [{ source: A1, data: `DEPLOY|0|${b64(COUNTER)}|300000|` }],
            async () => [{ source: A1, data: `EXECUTE|0|${await contractIndex(COUNTER)}|bump|` }],
        ], async ({ burn }) => {
            assert.deepStrictEqual((await statuses('contract_executions')).slice(-1), ['valid']);
            const burned = await balance(burn);
            assert.ok(burned > 0);
            assert.strictEqual(Number((await balance(A1) + burned).toFixed(8)), 100);
            assert.strictEqual(await supply(), 100);
        });
    });

    describe('a token with a guard, off BTC', function(){
        // What each sender holds in XCHAIN. This guard meters about 0.001 of the 2 XCHAIN BTC reserves, and an
        // AIRDROP or DIVIDEND to two holders costs 0.002, so LITTLE can pay such a fee but not all of the gas
        const NONE = POOR, LITTLE = 'mvuKWKvgzrkxh8QgNZ91vMBZUKN5BFYmo3', UNDER = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH',
            ENOUGH = 'mmqFL1hiu2RDuyS69KS9ko6uaMryhANwsz';
        const HOLDERS = [NONE, LITTLE, UNDER, ENOUGH], HELD = { [LITTLE]: '0.0025', [UNDER]: '1.9', [ENOUGH]: '5' };
        const FAR = T + 86400 * 100;
        const NEVER = Number.MAX_SAFE_INTEGER;

        const prices = (indexer) => { indexer.indexerDb.getLatestPrice = async (pair) =>
            ({ price: pair === 'XCHAIN/USD' ? '1.00000000' : '0.10000000', roundNumber: 7, block_timestamp: T }); };
        const coin = ({ indexer }) => { prices(indexer); return { outputs: [{ destination: indexer.config.ADDRESS.FEE_DESTINATION, amount: '10' }] }; };

        // Three blocks below START: the guarded token spread over four senders, its guard bound, two holders to pay.
        const setup = [
            (ctx) => [{ source: A1, data: 'ISSUE|0|GATED|100000|100000|0|x|100000', ...coin(ctx) },
                { source: A1, data: `DEPLOY|0|${b64(ALLOW)}|300000|`, ...coin(ctx) }, { source: A1, data: `LIST|0|2||${A1}|${A2}` },
                { source: A1, data: 'ISSUE|0|UNITS|3|3|0|x|3', ...coin(ctx) }, { source: A1, data: `SEND|0|UNITS|1|${A2}|x` }],
            async () => [...HOLDERS.map((to) => ({ source: A1, data: `SEND|0|GATED|1000|${to}|x` })),
                ...Object.entries(HELD).map(([to, amount]) => ({ source: A1, data: `SEND|0|XCHAIN|${amount}|${to}|x` }))],
            async (ctx) => [{ source: A1, data: `ISSUE|6|GATED|${await contractIndex(ALLOW)}|transfer|0|0|bind`, ...coin(ctx) },
                { source: A1, data: `ISSUE|6|GATED|${await contractIndex(ALLOW)}|trade|0|0|bind`, ...coin(ctx) }],
        ];
        const start = (coinName, height, blocks, check) => startingAt(height, () => withCoin(coinName, 'regtest', async (ctx) => {
            await seedGas(ctx.seeder, { addresses: [A1], amount: '100' });
            let at = 100;
            for(const block of [...setup, ...blocks]){
                await ctx.seeder.seedBlock(at, T + at, typeof block === 'function' ? await block(ctx) : block);
                await processBlocks(ctx.indexer);
                at++;
            }
            return check(ctx.indexer.config.ADDRESS);
        }));
        const held = async () => Object.fromEntries(await Promise.all(HOLDERS.map(async (who) => [who, await balance(who)])));
        const lastList = async () => Number((await rowsOf('SELECT MAX(action_index) AS n FROM lists'))[0].n);
        const last = async (table, count = HOLDERS.length) => (await statuses(table)).slice(-count);
        const VALID = HOLDERS.map(() => 'valid');
        // Every fee-bearing action that can also run the guard, once per sender
        const actions = (name) => ({
            ORDER: (who) => `ORDER|0|${name}|GATED|10|0|${name}|XCHAIN|1|0|${who}|${FAR}|||`,
            DISPENSER: (who) => `DISPENSER|0|${name}|GATED|10|0|50|${name}|XCHAIN|1|${who}||||${FAR}|||`,
            AIRDROP: (who, list) => `AIRDROP|0|GATED|1|${list}|x`,
            DIVIDEND: (who, list) => 'DIVIDEND|0|UNITS|GATED|1|',
            SWEEP: (who) => `SWEEP|0|${A2}|1|0|0|0|0|x`,
        });
        const TABLES = { ORDER: 'orders', DISPENSER: 'dispensers', AIRDROP: 'airdrops', DIVIDEND: 'dividends', SWEEP: 'sweeps' };

        for(const name of ['LTC', 'DOGE']){
            it(`${name}: a SEND works for every sender, with and without a coin output, as below the height`, async function(){
                const sends = (ctx) => HOLDERS.flatMap((who) => [{ source: who, data: `SEND|0|GATED|5|${A2}|x` },
                    { source: who, data: `SEND|0|GATED|5|${A2}|x`, ...coin(ctx) }]);
                const read = async ({ BURN }) => ({ statuses: await last('sends', 16), held: await held(), got: await balance(A2, 'GATED'),
                    burned: await balance(BURN), supply: await supply() });
                const released = await start(name, NEVER, [sends, sends], read);
                const opened = await start(name, START, [sends, sends], read);
                assert.deepStrictEqual(opened.statuses, Array(16).fill('valid'));
                assert.deepStrictEqual([released.statuses, released.held, released.got], [opened.statuses, opened.held, opened.got]);
                assert.strictEqual(opened.held[NONE], 0);
                assert.strictEqual(opened.held[LITTLE], 0, 'charged what it had');
                assert.ok(opened.held[UNDER] < 1.9 && opened.held[ENOUGH] < 5, 'the others paid the metered gas');
                // Only the place of the gas differs: gone from the supply before, at the burn address now
                assert.strictEqual(opened.supply, 100);
                assert.strictEqual(Number((released.supply + opened.burned).toFixed(8)), 100);
            });

            for(const action of Object.keys(TABLES)){
                it(`${name}: ${action} with the fee in coin works for every sender, as below the height`, async function(){
                    const block = async (ctx) => { const list = await lastList();
                        return HOLDERS.map((who) => ({ source: who, data: actions(name)[action](who, list), ...coin(ctx) })); };
                    const read = async () => ({ statuses: await last(TABLES[action]), held: await held(), gated: await balance(A2, 'GATED'), xchain: await balance(A2) });
                    const released = await start(name, NEVER, [block], read);
                    const opened = await start(name, START, [block], read);
                    assert.deepStrictEqual(opened.statuses, VALID);
                    assert.deepStrictEqual(opened, released);
                });

                it(`${name}: ${action} with the fee in XCHAIN is refused for the fee alone, never for guard gas`, async function(){
                    const block = async () => { const list = await lastList();
                        return HOLDERS.map((who) => ({ source: who, data: actions(name)[action](who, list) })); };
                    await start(name, START, [block], async () => {
                        const fee = Number((await rowsOf('SELECT MIN(amount) AS n FROM fees WHERE payment_mode = 2 AND amount > 0'))[0].n);
                        const told = await last(TABLES[action]), small = ['AIRDROP', 'DIVIDEND'].includes(action);
                        assert.ok(small ? fee === 0.002 : fee > 0.0025, 'the fee is ' + fee);
                        assert.deepStrictEqual(told, [NO_FUNDS, small ? 'valid' : NO_FUNDS, 'valid', 'valid']);
                        const now = await held();
                        assert.ok(HOLDERS.every((who) => now[who] >= 0), 'no balance below zero');
                        if(small) assert.strictEqual(now[LITTLE], 0, 'the guard took what the fee left');
                        assert.strictEqual(await supply(), 100);
                    });
                });
            }
        }

        it('BTC still refuses a guarded SEND from a sender below the 2 XCHAIN it reserves', async function(){
            await start('BTC', START, [HOLDERS.map((who) => ({ source: who, data: `SEND|0|GATED|5|${A2}|x` }))], async () => {
                const refused = 'invalid: insufficient funds (guard gas)';
                assert.deepStrictEqual(await last('sends'), [refused, refused, refused, 'valid']);
            });
        });
    });
});
