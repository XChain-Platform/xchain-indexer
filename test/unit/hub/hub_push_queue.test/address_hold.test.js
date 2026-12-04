// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const HubPushQueue = require('../../../../src/hub/hub_push_queue.js');

const HOLD_MS = 600000;
const QUEUE_OPTS = { intervalMs: 30000, baseBackoffMs: 30000, maxBackoffMs: HOLD_MS, batchSize: 50 };

// Model the due predicate of getPendingHubPushes over an in-memory table, so a
// deferred stamp keeps a row out of the batch exactly as the SQL does.
function dueRows(rows, clock, limit, opts){
    return [...rows.values()].filter(row => row.last_attempted_at === null ||
        row.last_attempted_at <= clock - Math.min(opts.baseBackoffMs *
            Math.pow(2, Math.min(Math.max(row.attempts, 1), 31) - 1), opts.maxBackoffMs))
        .slice(0, limit)
        .map(row => ({ ...row,
            last_attempted_at: row.last_attempted_at === null ? null : new Date(row.last_attempted_at) }));
}

function makeTableDb(rows, now){
    return {
        async getPendingHubPushes(limit, opts){ return dueRows(rows, now(), limit, opts); },
        async deferHubPush(id, delaySeconds){ rows.get(id).last_attempted_at = now() + delaySeconds * 1000; },
        async recordHubPushAttempt(id){ rows.get(id).attempts++; },
        async markHubPushDelivered(id){ rows.delete(id); },
        async poolQuery(sql, params){
            if(/SELECT delivered_to/.test(sql))
                return [{ delivered_to: JSON.stringify(rows.get(params[0]).delivered) }];
            if(/JSON_ARRAY_APPEND/.test(sql)){
                let row = rows.get(params[1]);
                if(!row.delivered.includes(params[0])) row.delivered.push(params[0]);
                return { affectedRows: 1 };
            }
            throw new Error('unexpected SQL: ' + sql);
        }
    };
}

// Two configured hubs; hub-a answers 429 with a ten-minute Retry-After until the test
// clears `world.throttled`, hub-b always accepts.
function makeHoldWorld(rowCount){
    let clock = 1700000000000;
    let rows = new Map();
    for(let id = 1; id <= rowCount; id++) rows.set(id, {
        id, push_type: 'oracle_price', payload: JSON.stringify({ n: id }),
        attempts: 0, last_attempted_at: null, status: 'pending', delivered: []
    });
    let world = { rows, throttled: true, retryAfterMs: HOLD_MS, calls: { 'http://hub-a': [], 'http://hub-b': [] },
        throttleOnce: {}, now: () => clock, advance: ms => { clock += ms; } };
    let hubClient = {
        enabled: true, hubUrl: 'http://hub-a', apiKey: 'key', reorgApiKey: 'key',
        async call(method, params, key, address){
            world.calls[address].push(params.n);
            if(address === 'http://hub-a' && world.throttled)
                throw Object.assign(new Error('slow down'), { rateLimited: true, retryAfterMs: world.retryAfterMs });
            let onceMs = world.throttleOnce[address];
            if(onceMs){
                delete world.throttleOnce[address];
                throw Object.assign(new Error('slow down'), { rateLimited: true, retryAfterMs: onceMs });
            }
            return { accepted: true };
        },
        pushOraclePrice(payload){ return this.call('pushoracleprice', payload, this.apiKey, this.hubUrl); }
    };
    let addresses = ['http://hub-a', 'http://hub-b'];
    let hubSelector = { status: () => ({ current: 'http://hub-a', pinned: false,
        candidates: addresses.slice(), trusted: addresses.slice() }), current: () => 'http://hub-a' };
    world.indexer = { hubClient, indexerDb: makeTableDb(rows, world.now), hubSelector };
    return world;
}

describe('HubPushQueue per-address rate-limit hold', function(){
    afterEach(function(){ sinon.restore(); });

    it('skips a held address for every later row while its hold lasts', async function(){
        let world = makeHoldWorld(10);
        sinon.stub(Date, 'now').callsFake(world.now);
        let queue = new HubPushQueue(world.indexer, QUEUE_OPTS);

        await queue.drain();
        world.advance(31000);
        await queue.drain();

        assert.deepStrictEqual(world.calls['http://hub-a'], [1], 'only the first row reaches the held hub');
        assert.deepStrictEqual(world.calls['http://hub-b'], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        assert.strictEqual(queue._throttledUntilMs, 0, 'a fan-out 429 never holds the whole queue');
        assert.strictEqual(world.rows.size, 10);
        for(let row of world.rows.values()) assert.strictEqual(row.attempts, 0, 'a 429 charges no attempt');
    });

    it('delivers to a held address again once its hold ends and settles every row', async function(){
        let world = makeHoldWorld(10);
        sinon.stub(Date, 'now').callsFake(world.now);
        let queue = new HubPushQueue(world.indexer, QUEUE_OPTS);

        await queue.drain();
        world.throttled = false;
        world.advance(HOLD_MS - 1000);
        await queue.drain();
        assert.deepStrictEqual(world.calls['http://hub-a'], [1], 'the hub is not retried before its hold ends');

        world.advance(2000);
        await queue.drain();

        assert.deepStrictEqual(world.calls['http://hub-a'], [1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        assert.deepStrictEqual(world.calls['http://hub-b'], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        assert.strictEqual(world.rows.size, 0, 'every row completes after the hold expires');
    });

    it('makes a row whose own backoff outlasts the hold due when the hold ends', async function(){
        let world = makeHoldWorld(1);
        world.retryAfterMs = 60000;
        Object.assign(world.rows.get(1), { attempts: 5, last_attempted_at: world.now() - HOLD_MS });
        sinon.stub(Date, 'now').callsFake(world.now);
        let queue = new HubPushQueue(world.indexer, QUEUE_OPTS);

        await queue.drain();
        assert.strictEqual(world.rows.get(1).attempts, 5, 'the 429 charges no attempt');
        world.throttled = false;
        world.advance(61000);
        await queue.drain();

        assert.deepStrictEqual(world.calls['http://hub-a'], [1, 1]);
        assert.strictEqual(world.rows.size, 0, 'the row settles one hold later, not one row backoff later');
    });
});

describe('HubPushQueue per-address hold deadlines', function(){
    afterEach(function(){ sinon.restore(); });

    it('retries a short-held address at its own hold end while a longer hold continues', async function(){
        let world = makeHoldWorld(10);
        world.throttleOnce['http://hub-b'] = 30000;
        sinon.stub(Date, 'now').callsFake(world.now);
        let queue = new HubPushQueue(world.indexer, QUEUE_OPTS);

        await queue.drain();
        assert.deepStrictEqual(world.calls['http://hub-b'], [1]);
        world.advance(31000);
        await queue.drain();

        assert.deepStrictEqual(world.calls['http://hub-b'], [1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
            'the longer hold on hub-a does not set the retry time for hub-b');
        assert.deepStrictEqual(world.calls['http://hub-a'], [1], 'hub-a stays held');
        assert.strictEqual(world.rows.size, 10);
        for(let row of world.rows.values()) assert.strictEqual(row.attempts, 0, 'a 429 charges no attempt');

        world.throttled = false;
        world.advance(HOLD_MS - 31000 - 1000);
        await queue.drain();
        assert.deepStrictEqual(world.calls['http://hub-a'], [1], 'rows re-defer to the remaining hold on hub-a');
        world.advance(2000);
        await queue.drain();
        assert.deepStrictEqual(world.calls['http://hub-a'], [1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        assert.strictEqual(world.rows.size, 0, 'every row settles once the remaining hold ends');
    });

    it('caps a fan-out Retry-After above maxBackoffMs and retries the address at the cap', async function(){
        let world = makeHoldWorld(1);
        world.retryAfterMs = HOLD_MS * 100;
        sinon.stub(Date, 'now').callsFake(world.now);
        let queue = new HubPushQueue(world.indexer, QUEUE_OPTS);

        await queue.drain();
        world.throttled = false;
        world.advance(HOLD_MS - 1000);
        await queue.drain();
        assert.deepStrictEqual(world.calls['http://hub-a'], [1], 'the hub is not retried before the cap');

        world.advance(2000);
        await queue.drain();

        assert.deepStrictEqual(world.calls['http://hub-a'], [1, 1], 'the hold ends at maxBackoffMs, not the asked wait');
        assert.strictEqual(world.rows.size, 0);
    });
});

describe('HubPushQueue short-hold deferral floor', function(){
    afterEach(function(){ sinon.restore(); });

    it('defers a Retry-After shorter than one normal interval for the full interval', async function(){
        const now = 1700000000000;
        const deferHubPush = sinon.stub().resolves();
        sinon.stub(Date, 'now').returns(now);
        let queue = new HubPushQueue({
            hubClient: { enabled: true },
            indexerDb: { deferHubPush }
        }, QUEUE_OPTS);

        await queue.deferHubPush({ id: 9, attempts: 0 }, now + 1000);

        assert.deepStrictEqual(deferHubPush.firstCall.args, [9, 0]);
    });
});
