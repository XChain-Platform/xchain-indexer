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
 * Integration: the edges of the XCHAIN fee lane off Bitcoin. XCHAIN arriving through the real
 * bridge pass and leaving again with a rollback, transactions signed on one side of the height
 * and confirmed on the other, the pre-flight around it, exact balances, an upload in parts, and
 * the supply on the far side of the bridge after a destroyed fee.
 *
 * Run with TEST_DB_* pointing at a disposable MariaDB and XCHAIN_DECODER_SQL_PATH set:
 *   npx mocha --no-config --exit test/integration/scenarios/parity/31_xchain_fee_boundary.test.js
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const sinon  = require('sinon');
const { decoderQuery, indexerQuery, createDatabases, createDecoderSchema, closeAll } = require('../../setup/db-connection');
const { withCoin, processBlocks } = require('../../setup/multi-chain');
const { seedGas } = require('../../setup/gas-seeder');
const { destroyFileIndexers } = require('../../setup/indexer-launcher');
const { readHashChain, assertHashChainsEqual, captureDbState, assertCapturedStatesEqual } = require('../../setup/equivalence');
const { withXchainFeeHeight, NEVER } = require('../../../helpers/xchain_fee_height.js');
const settle      = require('../../../../src/consensus/bridge_settle.js');
const proofClient = require('../../../../src/consensus/bridge_proof_client.js');
const { resolveEscrowAddress } = require('../../../../src/consensus/bridge_checkpoint_check.js');
const merkle  = require('../../../../src/consensus/merkle.js');
const subtree = require('../../../../src/consensus/gates/state_subtree_gate.js');

const A1 = 'mpAEYsk8fhxph1f8P9k7nYxfixstUr6LV9';
const A2 = 'mgNErQKtZ6V6ZZLrbdmtLBd5bHJzBDDC3L';
const T     = 1700000000;
const START = 103;
const FAR   = T + 86400 * 100;
const NOTICE = { LTC: 24, DOGE: 60 };
const NEEDS_COIN = 'invalid: insufficient fee (native coin output required)';
const NO_FUNDS   = 'invalid: insufficient funds (FEE)';
const issue = (tick, source = A1) => ({ source, data: `ISSUE|0|${tick}|1000|100|0|x` });

const rowsOf = (sql, args) => indexerQuery(sql, args || []);
async function balance(address, tick = 'XCHAIN'){
    const rows = await rowsOf(`SELECT b.amount FROM balances b
        JOIN index_addresses a ON a.id = b.address_id JOIN index_tickers t ON t.id = b.tick_id
        WHERE a.address = ? AND t.tick = ?`, [address, tick]);
    return rows.length ? String(Number(rows[0].amount)) : '0';
}
async function supply(tick = 'XCHAIN'){
    const rows = await rowsOf('SELECT k.supply FROM tokens k JOIN index_tickers t ON t.id = k.tick_id WHERE t.tick = ?', [tick]);
    return rows.length ? String(Number(rows[0].supply)) : null;
}
async function statuses(table, count){
    const all = (await rowsOf(`SELECT s.status FROM \`${table}\` x JOIN index_statuses s ON s.id = x.status_id
        ORDER BY x.action_index`)).map((row) => String(row.status));
    return count ? all.slice(-count) : all;
}
const lastFee = async () => String(Number((await rowsOf('SELECT amount FROM fees ORDER BY action_index DESC LIMIT 1'))[0].amount));

// A base58check address on the test prefix, one per number.
function addressOf(n){
    const sha  = (bytes) => crypto.createHash('sha256').update(bytes).digest();
    const body = Buffer.concat([Buffer.from([0x6f]), sha('payer ' + n).subarray(0, 20)]);
    let value = BigInt('0x' + Buffer.concat([body, sha(sha(body)).subarray(0, 4)]).toString('hex')), text = '';
    for(; value > 0n; value /= 58n) text = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[Number(value % 58n)] + text;
    return text;
}

// ---- a transfer as the hub signs it and the mirror delivers it. No Bitcoin node runs here: the escrow
// balance is a proof made by hand, so only the copied side of the bridge is judged.
const VALIDATORS = [0, 1, 2].map(() => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    return { pubkey: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'), privateKey };
});
const SNAPSHOT = 1200;
function escrowProof(row){
    const escrow = resolveEscrowAddress('BTC', row.dest_chain, 'regtest'), height = SNAPSHOT + 5;
    const key  = merkle.balanceKey('BTC', 'regtest', escrow, 'XCHAIN');
    const tree = new merkle.SparseMerkleTree();
    tree.set(key, merkle.amountLeaf('1000'));
    const roots = { balances_root: tree.rootHex(), stakes_root: merkle.toHex(merkle.EMPTY_SMT_ROOT) };
    return { chain: 'BTC', network: 'regtest', block_index: height, sub_roots: roots, address: escrow, tick: 'XCHAIN', balance: '1000',
        balance_proof: { siblings: tree.prove(key).siblings },
        checkpoint: { chain: 'BTC', network: 'regtest', block_index: height, checkpoint_seq: 77, snapshot_block: height,
            state_root: merkle.toHex(merkle.stateRoot(roots)), state_root_version: subtree.stateRootVersion(height, 'regtest', 'BTC') } };
}
async function bridgeIn(coin, atBlock, amount, to = A1, sourceIndex = atBlock){
    const row = { transfer_id: crypto.createHash('sha256').update(coin + sourceIndex).digest('hex'), snapshot_block: SNAPSHOT, network: 'regtest',
        src_chain: 'BTC', src_action_index: sourceIndex, src_address: A2, dest_chain: coin, dest_address: to, tick: 'XCHAIN', decimals: 8,
        amount, effective_time: T + atBlock, finalizing_view: 0, status: 'finalized' };
    row.validator_signatures = JSON.stringify(VALIDATORS.map(({ pubkey, privateKey }) =>
        ({ pubkey, sig: crypto.sign(null, Buffer.from(settle.transferCanonical(row), 'utf8'), privateKey).toString('hex') })));
    for(const [i, { pubkey }] of VALIDATORS.entries())
        await indexerQuery(`INSERT IGNORE INTO capability_snapshots (snapshot_block, capability, signing_pubkey, amount, source)
            VALUES (?, 'cross_chain', ?, '100', ?)`, [SNAPSHOT, pubkey, 'staker' + i]);
    const names = Object.keys(row);
    await indexerQuery(`INSERT INTO bridge_transfers (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, names.map((name) => row[name]));
}

describe('the edges of the XCHAIN fee lane @regression', function(){
    this.timeout(180000);

    before(async () => { await createDatabases(__filename); await createDecoderSchema(); });
    beforeEach(() => { sinon.stub(proofClient, 'buildEscrowProof').callsFake(async (row) => escrowProof(row)); });
    afterEach(() => sinon.restore());
    after(async () => { await destroyFileIndexers(__filename); await closeAll(); });

    // A chain whose block 99 holds the gas seed, if any; `add` appends and indexes blocks from 100 on.
    const chain = (coin, opts, fn) => withXchainFeeHeight(opts.start === undefined ? START : opts.start, () => withCoin(coin, 'regtest', async (ctx) => {
        if(opts.gas) await seedGas(ctx.seeder, { addresses: opts.gas, amount: opts.amount || '100' });
        else await ctx.seeder.seedBlock(99, T + 99, []);
        const { indexer } = ctx, { BURN: burn, DONATE1: donate, FEE_DESTINATION: feeAddress } = indexer.config.ADDRESS;
        indexer.indexerDb.getLatestPrice = async (pair) =>
            ({ price: pair === 'XCHAIN/USD' ? '1.00000000' : '0.10000000', roundNumber: 7, block_timestamp: T });
        const me = { ...ctx, burn, donate, feeAddress, height: 99 };
        me.inCoin = (tx) => ({ ...tx, outputs: [{ destination: feeAddress, amount: '10' }] });
        me.add = async (...blocks) => { for(const txs of blocks){
            me.height++;
            await ctx.seeder.seedBlock(me.height, T + me.height, txs.map((tx, i) => ({ txHash: crypto.createHash('sha256').update([me.height, i, tx.data].join(' ')).digest('hex'), ...tx })));
            await processBlocks(indexer);
        } };
        // The decoder's half of a reorg: the old blocks leave, the event names them, the next `add` replays
        me.reorgFrom = async (first) => {
            const gone = [];
            for(let h = first; h <= me.height; h++) gone.push(h);
            for(const table of ['transactions', 'blocks']) await decoderQuery(`DELETE FROM ${table} WHERE block_index >= ?`, [first]);
            await ctx.seeder.seedReorgEvent(gone);
            me.height = first - 1;
        };
        me.ask = async (extra = {}, source = A1) => await indexer.actions.computePreflight({ action: 'ISSUE', params: '0|ASKED|1000|100|0|x', source, ...extra });
        await processBlocks(indexer);
        return await fn(me);
    }));

    for(const name of ['LTC', 'DOGE']) describe(name + ': XCHAIN over the bridge', function(){

        it('pays fees from the block after the one that settles the first transfer', async function(){
            await chain(name, {}, async (me) => {
                await bridgeIn(name, 104, '10.00000000');
                await me.add([], [], [], [issue('EARLY')]);
                assert.strictEqual(await supply(), null, 'the transfer is not due yet');
                const silent = await me.ask();
                assert.deepStrictEqual([silent.valid, silent.feeMode], [true, 'native'], 'only the coin can pay so far');
                await me.add([issue('SAMEBLK')]);
                assert.deepStrictEqual([await supply(), await balance(A1)], ['10', '10']);
                const settled = await rowsOf("SELECT s.kind, i.action FROM bridge_settlements s JOIN actions a ON a.action_index = s.action_index JOIN index_actions i ON i.id = a.action_id");
                assert.deepStrictEqual(settled.map((row) => [row.kind, row.action]), [['transfer', 'XBRIDGE']]);
                assert.strictEqual((await me.ask()).feeModeNeeded, true, 'from here on silence costs XCHAIN');
                await me.add([issue('NEXTBLK')]);
                assert.deepStrictEqual((await statuses('issues')).filter((status) => status !== 'valid'), [NEEDS_COIN, NEEDS_COIN]);
                assert.deepStrictEqual([await balance(A1), await balance(me.donate), await supply()], ['9', '1', '10']);
            });
        });

        it('forgets the arrival with a rollback and follows it again when it comes back', async function(){
            const state = async () => ({ chain: await readHashChain(indexerQuery), state: await captureDbState(indexerQuery, { mode: 'content' }) });
            const tail = async (me) => {
                await me.add([issue('AGAIN')], [issue('STILL')]);
                assert.deepStrictEqual([await supply(), await balance(A1)], [null, '0']);
                assert.strictEqual((await me.ask()).feeMode, 'native');
                await bridgeIn(name, 106, '10.00000000', A1, 9106);
                await me.add([], [issue('BACK')]);
                assert.deepStrictEqual([await supply(), await balance(A1), await balance(me.donate)], ['10', '9', '1']);
                return await state();
            };
            // Both verdicts are known before the branch, so their ids agree in the comparison
            const shared = async (me) => await me.add([issue('SHARED'), me.inCoin(issue('SHAREDTOO'))], [], [], []);
            const fresh = await chain(name, {}, async (me) => { await shared(me); return await tail(me); });
            const rolled = await chain(name, {}, async (me) => {
                await bridgeIn(name, 104, '10.00000000');
                await shared(me);
                await me.add([], [issue('GONE')]);
                assert.strictEqual(await balance(A1), '9');
                await me.reorgFrom(104);
                await indexerQuery('DELETE FROM bridge_transfers');
                return await tail(me);
            });
            assertHashChainsEqual(rolled.chain, fresh.chain, 'rolled back', 'never saw it');
            assertCapturedStatesEqual(rolled.state, fresh.state, { labelA: 'rolled back', labelB: 'never saw it',
                ignoreTables: ['events', 'push_generations', 'index_statuses', 'bridge_transfers', 'capability_snapshots', 'index_transactions'] });
        });

        it('keeps the copied supply whole after a destroyed fee, and the rest can go home', async function(){
            await chain(name, {}, async (me) => {
                await bridgeIn(name, 103, '10.00000000');
                await me.add([{ source: A1, data: 'ADDRESS|0|1|0|1|' }], [], [], [], [issue('BURNS')]);
                assert.deepStrictEqual([await balance(A1), await balance(me.burn), await supply()], ['9', '1', '10'], 'ten arrived, ten here');
                await me.add([{ source: A1, data: `XBRIDGE|1|${A2}|8|home` }]);
                assert.deepStrictEqual(await statuses('xbridges', 1), ['valid']);
                const held = Number(await balance(A1)) + Number(await balance(me.burn));
                assert.deepStrictEqual([await supply(), held.toFixed(8)], ['2', '2.00000000'], 'eight went home, two stay here');
            });
        });
    });

    for(const name of ['LTC', 'DOGE']) describe(name + ': either side of the height', function(){

        it('charges a transaction signed below the height by the rule of the block that confirms it', async function(){
            await chain(name, { gas: [A1] }, async (me) => {
                await me.add([], [], []);
                assert.strictEqual(me.height, START - 1);
                const silent = await me.ask();
                assert.deepStrictEqual([(await me.ask({ feeMode: 'xchain' })).status, (await me.ask({ feeMode: 'native' })).valid], [NEEDS_COIN, true]);
                assert.deepStrictEqual([silent.valid, silent.xchainFee, silent.xchainFeeStartHeight], [false, '1.00000000', START], 'told before it is charged');
                await me.add([issue('NOCOIN'), me.inCoin(issue('WITHCOIN'))]);
                assert.deepStrictEqual(await statuses('issues', 2), ['valid', 'valid']);
                assert.strictEqual(await balance(A1), '99', 'only the one without a coin output paid XCHAIN');
            });
        });

        it('refuses a transaction signed from the height on that a reorg confirms below it, and takes nothing', async function(){
            await chain(name, { gas: [A1] }, async (me) => {
                await me.add([], [], [], []);
                assert.strictEqual((await me.ask({ feeMode: 'xchain' })).valid, true);
                await me.reorgFrom(102);
                await me.add([issue('NOCOIN'), me.inCoin(issue('WITHCOIN'))], [], []);
                assert.deepStrictEqual(await statuses('issues', 2), [NEEDS_COIN, 'valid']);
                assert.strictEqual(await balance(A1), '100');
            });
        });

        it('turns the pre-flight an hour before the rule, byte for byte the old answer before that', async function(){
            const asks = (me) => ({ silent: {}, xchain: { feeMode: 'xchain' }, native: { feeMode: 'native' },
                paying: { feeOutputs: [{ address: me.feeAddress, value: '10' }] }, short: { feeOutputs: [{ address: me.feeAddress, value: '0.1' }] },
                bare: { feeOutputs: [] } });
            const answers = async (me) => { const out = {};
                for(const [key, ask] of Object.entries(asks(me))) out[key] = JSON.stringify(await me.ask(ask)).replace(',"cached":true', '');
                return out; };
            const seen = {}, later = 102 + NOTICE[name] + 1;
            for(const start of [START, later, NEVER]) await chain(name, { gas: [A1], start }, async (me) => {
                await me.add([], [], []);
                seen[start] = [await answers(me)];
                await me.add([]);
                seen[start].push(await answers(me));
            });
            const parsed = (answersAt) => Object.fromEntries(Object.entries(answersAt).map(([key, text]) => [key, JSON.parse(text)]));
            assert.deepStrictEqual(seen[later][0], seen[NEVER][0], 'the last block before the notice');
            const soon = parsed(seen[START][0]), first = parsed(seen[later][1]), none = parsed(seen[NEVER][0]);
            for(const [told, height] of [[soon, START], [first, later]]){
                assert.deepStrictEqual([told.silent.valid, told.silent.feeModeNeeded, told.silent.feeMode, told.silent.xchainFee, told.silent.xchainFeeStartHeight],
                    [false, true, 'xchain', '1.00000000', height]);
                assert.deepStrictEqual([told.native.valid, told.paying.valid, told.paying.feeMode], [true, true, 'native']);
                assert.deepStrictEqual([told.xchain.status, told.bare.status, told.xchain.xchainFeeStartHeight], [NEEDS_COIN, NEEDS_COIN, height]);
                assert.match(told.short.status, /^invalid: insufficient native coin fee/);
            }
            assert.deepStrictEqual(soon.native, none.native, 'a named coin payment is answered as ever');
            const now = parsed(seen[START][1]);
            const short = (key) => [now[key].valid, now[key].feeMode, now[key].xchainFee, now[key].feeTick, now[key].feeModeNeeded];
            assert.deepStrictEqual(short('silent'), [false, 'xchain', '1.00000000', 'XCHAIN', true]);
            assert.deepStrictEqual(short('xchain'), [true, 'xchain', '1.00000000', 'XCHAIN', undefined]);
            assert.deepStrictEqual(short('native'), [true, 'native', '1.00000000', 'XCHAIN', undefined]);
            assert.deepStrictEqual(short('paying'), short('native'));
            assert.deepStrictEqual(short('bare'), short('xchain'));
            assert.strictEqual(now.short.valid, false, 'an output that is too small is judged as on chain: ' + now.short.status);
        });

        it('gives the whole fee of a BATCH and of an AIRDROP with two legs beforehand', async function(){
            await chain(name, { gas: [A1] }, async (me) => {
                await me.add([], [], [], [issue('MANY'), { source: A1, data: `LIST|0|2||${A1}|${A2}` }, { source: A1, data: 'ISSUE|0|DROP|1000|1000|0|x|1000' }]);
                const list = Number((await rowsOf('SELECT MAX(action_index) AS n FROM lists'))[0].n);
                for(const [action, params] of [['BATCH', '0|ISSUE|0|MANY.A|1000|100|0|x;ISSUE|0|MANY.B|1000|100|0|x'], ['AIRDROP', `2|DROP|1|${list}|DROP|2|${list}`]]){
                    const told = await me.ask({ action, params, feeMode: 'xchain' }), before = Number(await balance(A1));
                    assert.strictEqual((await me.ask({ action, params })).valid, false);
                    await me.add([{ source: A1, data: `${action}|${params}` }]);
                    assert.strictEqual(told.valid, true);
                    assert.strictEqual((before - Number(await balance(A1))).toFixed(8), told.xchainFee, action);
                }
            });
        });

        it('judges the commands of a BATCH and the legs of an AIRDROP as the block that books them', async function(){
            await chain(name, { gas: [A1] }, async (me) => {
                await me.add([], [], [], [me.inCoin(issue('MANY')), { source: A1, data: `LIST|0|2||${A1}|${A2}` }, me.inCoin({ source: A1, data: 'ISSUE|0|DROP|1000|1000|0|x|1000' })]);
                const list = Number((await rowsOf('SELECT MAX(action_index) AS n FROM lists'))[0].n);
                const paying = (amount, data) => ({ source: A1, data, outputs: [{ destination: me.feeAddress, amount }] });
                let n = 0;
                for(const share of [1, 0.96, 0.5]){
                    n++;
                    const batch = `0|ISSUE|0|MANY.A${n}|1000|100|0|x;ISSUE|0|MANY.B${n}|1000|100|0|x`, drop = `2|DROP|1|${list}|DROP|2|${list}`;
                    for(const [action, params, table] of [['BATCH', batch, 'issues'], ['AIRDROP', drop, 'airdrops']]){
                        // One XCHAIN is ten coins here, and both actions owe two equal fees
                        const whole = (await me.ask({ action, params, feeMode: 'xchain' })).xchainFee, value = (Number(whole) * 10 * share).toFixed(8);
                        const told = await me.ask({ action, params, feeOutputs: [{ address: me.feeAddress, value }] });
                        await me.add([paying(value, action + '|' + params)]);
                        const booked = await statuses(table, 2), text = action + ' paid with ' + share + ' of the fee: ' + booked;
                        assert.deepStrictEqual([told.feeMode, told.xchainFee], ['native', whole], text);
                        assert.deepStrictEqual(booked.map((status) => status === 'valid'), [true, share === 1], text);
                        if(action === 'BATCH') assert.deepStrictEqual([told.valid, told.subCommands.map((row) => row.status)], [true, booked], text);
                        else assert.strictEqual(told.status, booked.find((status) => status !== 'valid') || 'valid', text);
                    }
                }
                assert.strictEqual(await balance(A1), '100', 'nothing was paid in XCHAIN');
            });
        });

        it('names what an upload part and a contract cost, and the guard of a token, without a mode', async function(){
            await chain(name, { gas: [A1], amount: '900' }, async (me) => {
                const code = "module.exports={ meta:{ name:'Allow Guard', description:'Permits every gated transfer.', version:'1.0.0' }, guard:function(){ return {}; } };";
                const b64 = Buffer.from(code, 'utf8').toString('base64'), hash = crypto.createHash('sha256').update('another').digest('hex');
                await me.add([]);
                const early = [];
                for(const [action, params] of [['DEPLOY', `4|${hash}|0|2|${b64.slice(0, 80)}`], ['DEPLOY', `0|${b64}|300000|`], ['EXECUTE', '0|1|guard|']]){
                    const told = await me.ask({ action, params });
                    assert.deepStrictEqual([told.valid, told.denied, told.feeModeNeeded, told.xchainFeeStartHeight], [false, undefined, true, START], action + ' below the height');
                    early.push([told.xchainFee, told.leastXchainFee, told.constructorLimitXchainFee]);
                }
                await me.add([], [], []);
                const cost = async (action, params) => {
                    const told = await me.ask({ action, params }), before = Number(await balance(A1));
                    assert.deepStrictEqual([told.valid, told.denied, told.feeModeNeeded, told.feeMode, told.feeTick], [false, undefined, true, 'xchain', 'XCHAIN'], action);
                    await me.add([{ source: A1, data: `${action}|${params}` }]);
                    return { told, paid: before - Number(await balance(A1)) };
                };
                const part = await cost('DEPLOY', `4|${hash}|0|2|${b64.slice(0, 80)}`);
                assert.ok(part.paid > 0);
                assert.strictEqual(part.told.xchainFee, part.paid.toFixed(8));
                const whole = await cost('DEPLOY', `0|${b64}|300000|`), named = await me.ask({ action: 'DEPLOY', params: `0|${b64}|300000|`, feeMode: 'xchain' });
                assert.deepStrictEqual(await rowsOf('SELECT s.status FROM contracts c JOIN index_statuses s ON s.id = c.status_id').then((rows) => rows.map((row) => row.status)), ['valid']);
                if(whole.told.xchainFee === null)
                    assert.ok(Number(whole.told.leastXchainFee) <= Number(whole.paid.toFixed(8)) && whole.paid <= Number(whole.told.constructorLimitXchainFee), JSON.stringify(whole));
                else assert.strictEqual(whole.told.xchainFee, whole.paid.toFixed(8));
                assert.deepStrictEqual(early.slice(0, 2), [part.told, whole.told].map((told) => [told.xchainFee, told.leastXchainFee, told.constructorLimitXchainFee]),
                    'the amounts named below the height are the ones taken above it');
                assert.deepStrictEqual([named.denied, named.valid, named.xchainFee, named.leastXchainFee], [true, null, whole.told.xchainFee, whole.told.leastXchainFee]);
                const contract = Number((await rowsOf('SELECT MAX(action_index) AS n FROM contracts'))[0].n);
                const call = await me.ask({ action: 'EXECUTE', params: `0|${contract}|guard|` });
                assert.deepStrictEqual([call.valid, call.denied, call.feeModeNeeded], [false, undefined, true]);
                await me.add([{ source: A1, data: 'ISSUE|0|GATED|9000|9000|0|x|9000' }], [{ source: A1, data: `ISSUE|6|GATED|${contract}|trade|0|0|bind` }]);
                const order = { action: 'ORDER', params: `0|${name}|GATED|10|0|${name}|XCHAIN|1|0|${A1}|${FAR}|||` };
                const silent = await me.ask(order), stated = await me.ask({ ...order, feeMode: 'native' });
                assert.deepStrictEqual([stated.valid, stated.guardInert], [null, true]);
                assert.deepStrictEqual([silent.valid, silent.guardInert, silent.feeModeNeeded, silent.xchainFee], [false, false, true, null]);
                assert.strictEqual(silent.guardInertReason, stated.guardInertReason);
            });
        });

        it('tells a payer without any XCHAIN what a BATCH would cost', async function(){
            await chain(name, { gas: [A2] }, async (me) => {
                await me.add([], [], [], [me.inCoin(issue('MANY'))]);
                const told = await me.ask({ action: 'BATCH', params: '0|ISSUE|0|MANY.A|1000|100|0|x;ISSUE|0|MANY.B|1000|100|0|x' });
                const paid = await me.ask({ action: 'BATCH', params: '0|ISSUE|0|MANY.A|1000|100|0|x', feeMode: 'xchain' });
                assert.deepStrictEqual([told.valid, told.feeModeNeeded, told.feeAffordable], [false, true, false], told.status);
                assert.strictEqual(told.xchainFee, (2 * Number(paid.xchainFee)).toFixed(8), 'both commands');
                assert.ok(Number(paid.xchainFee) > 0);
            });
        });

        it('tells a payer without enough XCHAIN what it lacks', async function(){
            await chain(name, { gas: [A1], amount: '0.4' }, async (me) => {
                await me.add([], [], [], []);
                for(const ask of [{}, { feeMode: 'xchain' }]){
                    const told = await me.ask(ask);
                    assert.deepStrictEqual([told.valid, told.status, told.xchainFee, told.feeTokenBalance, told.feeAffordable],
                        [false, NO_FUNDS, '1.00000000', '0.40000000', false]);
                }
            });
        });
    });

    for(const name of ['LTC', 'DOGE']) describe(name + ': a balance that fits exactly', function(){
        // Every way to spend XCHAIN and owe a fee in one action: [table, spent beside the fee, wire]
        const SPENDS = {
            ISSUE:     ['issues', 0, (who, list, n) => `ISSUE|0|FIT${n}|1000|100|0|x`],
            ORDER:     ['orders', 3, (who) => `ORDER|0|${name}|XCHAIN|3|0|${name}|UNITS|1|0|${who}|${FAR}|||`],
            SWAP:      ['swaps', 3, (who) => `SWAP|0|${name}|XCHAIN|3|0|${name}|UNITS|1|0|${who}|${FAR}|||`],
            DISPENSER: ['dispensers', 2, (who) => `DISPENSER|0|${name}|XCHAIN|1|0|2|${name}|UNITS|1|${who}||||${FAR}|||`],
            AIRDROP:   ['airdrops', 2, (who, list) => `AIRDROP|0|XCHAIN|1|${list}|x`],
            DIVIDEND:  ['dividends', 3, () => 'DIVIDEND|0|UNITS|XCHAIN|1|'],
            XBRIDGE:   ['xbridges', 2, () => `XBRIDGE|1|${A2}|2|home`],
            SWEEP:     ['sweeps', 0, () => `SWEEP|0|${A2}|1|0|0|0|0|x`],
        };
        it('pays the fee and the amount to the last unit, and one unit less is refused with nothing taken', async function(){
            await chain(name, { gas: [A1], amount: '900' }, async (me) => {
                await me.add([], [], [me.inCoin({ source: A1, data: 'ISSUE|0|UNITS|3|3|0|x|3' }), { source: A1, data: `LIST|0|2||${A1}|${A2}` }],
                    [{ source: A1, data: `SEND|0|UNITS|1|${A2}|x` }]);
                const list = Number((await rowsOf('SELECT MAX(action_index) AS n FROM lists'))[0].n);
                let n = 0;
                for(const [action, [table, spent, wire]] of Object.entries(SPENDS)){
                    const [rich, exact, under] = [addressOf(++n), addressOf(++n), addressOf(++n)];
                    const give = (to, amount) => ({ source: A1, data: `SEND|0|XCHAIN|${amount}|${to}|x` });
                    await me.add([give(rich, 50)]);
                    await me.add([{ source: rich, data: wire(rich, list, ++n) }]);
                    assert.deepStrictEqual(await statuses(table, 1), ['valid'], action);
                    const fee = await lastFee(), whole = (Number(fee) + spent).toFixed(8), less = (Number(fee) + spent - 0.00000001).toFixed(8);
                    assert.ok(Number(fee) > 0, action + ' costs a fee');
                    await me.add([give(exact, whole), give(under, less)]);
                    await me.add([{ source: exact, data: wire(exact, list, ++n) }, { source: under, data: wire(under, list, ++n) }]);
                    const [fits, misses] = await statuses(table, 2);
                    assert.strictEqual(fits, 'valid', action + ' with ' + whole);
                    assert.match(misses, /^invalid: insufficient funds/, action + ' with ' + less);
                    assert.deepStrictEqual([await balance(exact), await balance(under)], ['0', String(Number(less))], action);
                }
                assert.strictEqual(await supply(), String(900 - 2 * 2), 'only what went home left the supply');
            });
        });

        it('is not refused for guard gas when the balance is the fee and less than the guard costs', async function(){
            const guard = "module.exports={ meta:{ name:'Allow Guard', description:'Permits every gated transfer.', version:'1.0.0' }, guard:function(){ return {}; } };";
            const GUARDED = {
                ORDER:     ['orders', (who) => `ORDER|0|${name}|GATED|10|0|${name}|UNITS|1|0|${who}|${FAR}|||`],
                SWAP:      ['swaps', (who) => `SWAP|0|${name}|GATED|10|0|${name}|UNITS|1|0|${who}|${FAR}|||`],
                DISPENSER: ['dispensers', (who) => `DISPENSER|0|${name}|GATED|10|0|50|${name}|UNITS|1|${who}||||${FAR}|||`],
                AIRDROP:   ['airdrops', (who, list) => `AIRDROP|0|GATED|1|${list}|x`],
                DIVIDEND:  ['dividends', () => 'DIVIDEND|0|UNITS|GATED|1|'],
                SWEEP:     ['sweeps', () => `SWEEP|0|${A2}|1|0|0|0|0|x`],
            };
            await chain(name, { gas: [A1], amount: '900' }, async (me) => {
                await me.add([me.inCoin({ source: A1, data: 'ISSUE|0|GATED|9000|9000|0|x|9000' }), me.inCoin({ source: A1, data: 'ISSUE|0|UNITS|3|3|0|x|3' }),
                    me.inCoin({ source: A1, data: `DEPLOY|0|${Buffer.from(guard, 'utf8').toString('base64')}|300000|` }), { source: A1, data: `LIST|0|2||${A1}|${A2}` }], [], []);
                const contract = Number((await rowsOf('SELECT MAX(action_index) AS n FROM contracts'))[0].n);
                const list = Number((await rowsOf('SELECT MAX(action_index) AS n FROM lists'))[0].n);
                const wires = Object.values(GUARDED), rich = wires.map((_, i) => addressOf(100 + i)), tight = wires.map((_, i) => addressOf(200 + i));
                const give = (tick, to, amount) => ({ source: A1, data: `SEND|0|${tick}|${amount}|${to}|x` });
                await me.add([...rich, ...tight].map((to) => give('GATED', to, 100)), rich.map((to) => give('XCHAIN', to, 9)),
                    ['transfer', 'trade'].map((hook) => me.inCoin({ source: A1, data: `ISSUE|6|GATED|${contract}|${hook}|0|0|bind` })));
                const block = async (who) => { await me.add(wires.map(([, wire], i) => ({ source: who[i], data: wire(who[i], list) })));
                    return (await Promise.all(wires.map(([table]) => statuses(table, 1)))).flat(); };
                const VALID = wires.map(() => 'valid');
                assert.deepStrictEqual(await block(rich), VALID);
                const costs = await Promise.all(rich.map(async (who) => {
                    const fee = Number((await rowsOf(`SELECT f.amount FROM fees f JOIN actions a ON a.action_index = f.action_index
                        JOIN index_addresses s ON s.id = a.source_id WHERE s.address = ?`, [who]))[0].amount);
                    return { fee, guard: 9 - fee - Number(await balance(who)) };
                }));
                // The SWEEP takes the rest of the balance along, so its guard cost is not read here
                assert.ok(costs.slice(0, -1).every(({ fee, guard }) => fee > 0 && guard > 0.00001), JSON.stringify(costs));
                await me.add(tight.map((to, i) => give('XCHAIN', to, (costs[i].fee + 0.00001).toFixed(8))));
                assert.deepStrictEqual(await block(tight), VALID);
                assert.deepStrictEqual(await Promise.all(tight.map((who) => balance(who))), wires.map(() => '0'));
            });
        });

        it('settles free SENDs of the whole balance and lets a BATCH run dry in order', async function(){
            await chain(name, { gas: [A1, A2], amount: '1.5' }, async (me) => {
                await me.add([], [], []);
                await me.add([{ source: A1, data: `BATCH|0|ISSUE|0|DRAIN|1000|100|0|x;SEND|0|XCHAIN|0.5|${A2}|x;ISSUE|0|DRAIN.A|1000|100|0|x` }]);
                assert.deepStrictEqual(await statuses('issues', 2), ['valid', NO_FUNDS]);
                assert.deepStrictEqual([await statuses('sends', 1), await balance(A1), await balance(A2)], [['valid'], '0', '2']);
                await me.add([{ source: A2, data: `SEND|0|XCHAIN|2|${A1}|x` }]);
                assert.deepStrictEqual([await balance(A1), await balance(A2)], ['2', '0']);
            });
        });
    });

    for(const name of ['LTC', 'DOGE']) describe(name + ': a contract uploaded in parts across the height', function(){
        const code = "module.exports={meta:{name:'Pieces',description:'A contract sent in pieces.',version:'1.0.0'},run:function(){return {};}};";
        const b64  = Buffer.from(code, 'utf8').toString('base64'), cut = Math.ceil(b64.length / 2);
        const hash = crypto.createHash('sha256').update(code).digest('hex');
        const part = (i) => ({ source: A1, data: `DEPLOY|4|${hash}|${i}|2|${i ? b64.slice(cut) : b64.slice(0, cut)}` });
        const assemble = { source: A1, data: `DEPLOY|2|${hash}|100000|` };
        const contracts = async () => (await rowsOf('SELECT s.status FROM contracts c JOIN index_statuses s ON s.id = c.status_id ORDER BY c.action_index')).map((row) => row.status);

        it('assembles with the early part paid in coin and the rest in XCHAIN', async function(){
            await chain(name, { gas: [A1] }, async (me) => {
                await me.add([], [], [me.inCoin(part(0))]);
                assert.strictEqual(await balance(A1), '100');
                await me.add([part(1)], [assemble]);
                const mixed = Number(await balance(A1));
                assert.deepStrictEqual(await contracts(), ['valid']);
                assert.ok(mixed < 100, 'the later parts paid XCHAIN');
                assert.strictEqual((mixed + Number(await balance(me.burn))).toFixed(8), '100.00000000');
                assert.strictEqual(await supply(), '100');
            });
        });

        it('leaves out a part sent without a coin output below the height, and takes it when sent again', async function(){
            await chain(name, { gas: [A1] }, async (me) => {
                await me.add([], [], [part(0)]);
                assert.strictEqual(await balance(A1), '100', 'nothing charged below the height');
                await me.add([part(1)], [assemble]);
                assert.notDeepStrictEqual((await contracts()).slice(-1), ['valid']);
                await me.add([part(0)]);
                assert.ok((await contracts()).includes('valid'), JSON.stringify(await contracts()));
                assert.strictEqual(await supply(), '100');
            });
        });
    });
});
