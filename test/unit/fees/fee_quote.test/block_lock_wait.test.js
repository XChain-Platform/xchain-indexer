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
// Pin how long a block waits for the transaction mutex behind public fee quotes: it passes
// queued quotes, and a quote that may enter the VM holds the mutex for at most the cap.

const assert = require('assert');

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const Actions  = require('../../../../src/actions/index.js');
const Database = require('../../../../src/db');
const { requireWithFreshConfig } = require('../../../helpers/fresh_config.js');
const { sleep } = require('../../../helpers/wait.js');
const { FEE_DEST, makeUtil, makeDb, makeCtx } = require('./helpers/quote_ctx.js');

const ACTIONS_PATH = require.resolve('../../../../src/actions/index.js');
const EXECUTE_GATE = 'XC_EXECUTE_NATIVE_METERED_GAS_REGTEST_ACTIVATION';
const LTC_PRICES = { 'XCHAIN/USD': '1.00000000', 'LTC/USD': '100.00000000' };
const EXECUTE_REQUEST = { action: 'EXECUTE', params: ['0', 'contract1', 'method'], source: 'src' };
const BATCH_EXECUTE_REQUEST = { action: 'BATCH', params: '0|DEPOSIT|0|JDOG|1|7;EXECUTE|0|7|claim', source: 'src' };
const BATCH_SEND_REQUEST = { action: 'BATCH', params: '0|DEPOSIT|0|JDOG|1|7;SEND|JDOG|1|dest', source: 'src' };
const HOLD_CAP_MS = 2500;

// Run fn with the native-metered EXECUTE gate armed, so exact EXECUTE dry-runs in the VM.
async function withMeteredExecute(fn){
    const before = process.env[EXECUTE_GATE];
    process.env[EXECUTE_GATE] = '0';
    try { return await fn(); }
    finally {
        if(before === undefined) delete process.env[EXECUTE_GATE];
        else process.env[EXECUTE_GATE] = before;
    }
}

// Use the real Database transaction and mutex methods over a connection that does nothing.
function makeTxDb(){
    let db = Object.assign(Object.create(Database.prototype), makeDb({ prices: LTC_PRICES }));
    db.apiView = () => db;
    db._txLock = { locked: false, queue: [] };
    db._txEpoch = 0;
    db.transactionConnection = null;
    db._statusActionIdCache = {
        committed: { status: new Map(), action: new Map() },
        pending:   { status: new Map(), action: new Map() }
    };
    db.clearSmtNameCaches = () => {};
    let conn = { beginTransaction: async () => {}, rollback: async () => {},
                 commit: async () => {}, release: async () => {} };
    db.getConnection = async () => conn;
    return db;
}

// Use the real computeFeeQuote and dryRunAction; the handler models a VM run that never ends.
function makeHoldCtx(){
    let db = makeTxDb();
    let { ctx } = makeCtx(makeUtil('LTC', FEE_DEST), db, {});
    ctx.dryRunAction = Actions.prototype.dryRunAction;
    ctx.entered = 0;
    ctx.processTransaction = () => { ctx.entered++; return new Promise(() => {}); };
    return { ctx, db };
}

// Keep three exact EXECUTE quotes in flight until halt() or stop() is called.
function startQuoteStream(ctx){
    let state = { streaming: true, answers: [] };
    let stream = async () => {
        while(state.streaming){
            state.answers.push(await ctx.computeFeeQuote.call(ctx, EXECUTE_REQUEST, true));
            // Yield a macrotask so a quote that answers without a timer cannot spin the loop.
            await sleep(1);
        }
    };
    let streams = [stream(), stream(), stream()];
    state.halt = () => { state.streaming = false; };
    state.stop = () => { state.halt(); return Promise.all(streams); };
    return state;
}

// Queue a block behind a quote that holds the mutex and time its grant.
async function timeBlockGrant(ctx, db){
    let started = Date.now(), enteredAtGrant = null;
    let block = db.beginTransaction().then(() => { enteredAtGrant = ctx.entered; return 'block'; });
    let deadline = sleep(HOLD_CAP_MS + 1500).then(() => 'deadline');
    let first = await Promise.race([block, deadline]);
    return { first, waited: Date.now() - started, enteredAtGrant };
}

describe('block transaction-lock wait behind public quotes', function () {
    it('grants an unbounded block waiter before queued public quotes', async function () {
        let db = makeTxDb();
        await db.acquireTxLock();
        let order = [];
        let quote = (name) => db.acquireTxLock(1000).then(() => {
            order.push(name);
            db.releaseTxLock();
        });
        let firstQuote = quote('quote-1');
        let secondQuote = quote('quote-2');
        let block = db.acquireTxLock().then(() => {
            order.push('block');
            db.releaseTxLock();
        });

        db.releaseTxLock();
        await Promise.all([block, firstQuote, secondQuote]);
        assert.deepStrictEqual(order, ['block', 'quote-1', 'quote-2']);
    });
});

describe('block transaction-lock wait behind public quotes', function () {
    describe('VM quote hold cap selection', function () {
        it('passes the hold cap to a VM-entering exact quote and the full timeout elsewhere', async function () {
            let util = makeUtil('LTC', FEE_DEST);
            let exact = makeCtx(util, makeDb({ prices: LTC_PRICES }), { dryRun: { xchainFee: '0.50000000' } });
            await withMeteredExecute(() => exact.ctx.computeFeeQuote.call(exact.ctx, EXECUTE_REQUEST, true));
            assert.strictEqual(exact.calls.dryRunArgs.timeoutMs, HOLD_CAP_MS);

            let keyless = makeCtx(util, makeDb({ prices: LTC_PRICES }), {});
            await keyless.ctx.computeFeeQuote.call(keyless.ctx, { action: 'ISSUE', params: '0|NEWTOK', source: 'src' });
            assert.strictEqual(keyless.calls.dryRunArgs.timeoutMs, 10000, 'a non-VM quote keeps its run timeout');

            let exactIssue = makeCtx(util, makeDb({ prices: LTC_PRICES }), {});
            await exactIssue.ctx.computeFeeQuote.call(exactIssue.ctx, { action: 'ISSUE', params: '0|NEWTOK', source: 'src' }, true);
            assert.strictEqual(exactIssue.calls.dryRunArgs.timeoutMs, 10000, 'exact alone does not cap a non-VM run');
        });

        it('caps an exact mandatory-native BATCH, which may run EXECUTE, and not the keyless one', async function () {
            let util = makeUtil('DOGE', FEE_DEST);
            let exact = makeCtx(util, makeDb({}), {});
            await withMeteredExecute(() => exact.ctx.computeFeeQuote.call(exact.ctx, BATCH_EXECUTE_REQUEST, true));
            assert.strictEqual(exact.calls.dryRunArgs.timeoutMs, HOLD_CAP_MS);

            let keyless = makeCtx(util, makeDb({}), {});
            await withMeteredExecute(() => keyless.ctx.computeFeeQuote.call(keyless.ctx, BATCH_SEND_REQUEST));
            assert.strictEqual(keyless.calls.dryRunArgs.timeoutMs, 10000);
        });

        it('a lower INDEXER_FEEQUOTE_TIMEOUT_MS still wins over the cap', async function () {
            let prev = process.env.INDEXER_FEEQUOTE_TIMEOUT_MS;
            process.env.INDEXER_FEEQUOTE_TIMEOUT_MS = '1200';
            try {
                const FreshActions = requireWithFreshConfig(ACTIONS_PATH);
                let built = makeCtx(makeUtil('LTC', FEE_DEST), makeDb({ prices: LTC_PRICES }),
                    { dryRun: { xchainFee: '0.50000000' }, actions: FreshActions });
                await withMeteredExecute(() => built.ctx.computeFeeQuote.call(built.ctx, EXECUTE_REQUEST, true));
                assert.strictEqual(built.calls.dryRunArgs.timeoutMs, 1200);
            } finally {
                if(prev === undefined) delete process.env.INDEXER_FEEQUOTE_TIMEOUT_MS;
                else process.env.INDEXER_FEEQUOTE_TIMEOUT_MS = prev;
            }
        });
    });
});

describe('block transaction-lock wait behind public quotes', function () {
    describe('VM quote hold cap under load', function () {
        it('bounds a block\'s lock wait by the cap under a back-to-back exact quote stream', async function () {
            this.timeout(15000);
            let { ctx, db } = makeHoldCtx();
            await withMeteredExecute(async () => {
                let quotes = startQuoteStream(ctx);
                try {
                    while(ctx.entered === 0) await sleep(5);
                    assert.strictEqual(db._txLock.locked, true, 'the first quote holds the mutex inside its handler');
                    await sleep(20);

                    let { first, waited, enteredAtGrant } = await timeBlockGrant(ctx, db);
                    assert.strictEqual(first, 'block', 'the block got the mutex within the cap, not the 10s run timeout (' + waited + 'ms)');
                    // Let the queued quotes give up on the held lock, then release it as a commit would.
                    await quotes.stop();
                    assert.strictEqual(enteredAtGrant, 1, 'no queued quote ran ahead of the block');

                    let capped = quotes.answers.filter((a) => !a.busy);
                    assert.strictEqual(capped.length, 1, 'only the holder ran; every queued quote answered busy');
                    assert.strictEqual(capped[0].noVerdict, true, 'a capped run answers no-verdict, never a fee');
                    assert.strictEqual(capped[0].xchainFee, null);
                    assert.match(capped[0].error, /exceeded 2500ms/);
                    await db.rollbackTransaction();
                    assert.strictEqual(db._txLock.locked, false);
                } finally { quotes.halt(); }
            });
        });
    });
});

describe('block transaction-lock wait behind public quotes', function () {
    describe('VM quote hold cap with live quotes queued ahead', function () {
        it('grants a block that queued behind re-issued live quotes before any of them', async function () {
            this.timeout(15000);
            let { ctx, db } = makeHoldCtx();
            await withMeteredExecute(async () => {
                let quotes = startQuoteStream(ctx);
                let liveWaiters = () => db._txLock.queue.filter((w) => !w.settled).length;
                try {
                    // Wait for two busy answers whose quotes re-queued, live, ahead of the block.
                    while(quotes.answers.length < 2 || liveWaiters() < 2) await sleep(5);
                    assert.strictEqual(ctx.entered, 1, 'the holder is still inside its handler');

                    let { first, waited, enteredAtGrant } = await timeBlockGrant(ctx, db);
                    assert.strictEqual(first, 'block', 'the block got the mutex within the cap (' + waited + 'ms)');
                    await quotes.stop();
                    assert.strictEqual(enteredAtGrant, 1, 'no live queued quote ran ahead of the block');
                    await db.rollbackTransaction();
                    assert.strictEqual(db._txLock.locked, false);
                } finally { quotes.halt(); }
            });
        });
    });
});
