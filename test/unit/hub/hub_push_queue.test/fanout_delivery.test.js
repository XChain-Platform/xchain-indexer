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
const { makeRow } = require('./helpers/fixtures.js');

function makeFanoutIndexer(initialCandidates, downAddresses, initialTrusted){
    let candidates = initialCandidates.slice();
    let trusted = (initialTrusted || initialCandidates).slice();
    let calls = [];
    let deliveredTo = new Map();
    let down = new Set(downAddresses || []);

    let hubClient = {
        enabled: true,
        hubUrl: candidates[0],
        apiKey: 'push-key',
        reorgApiKey: 'reorg-key',
        call: sinon.stub().callsFake(async function(method, params, key, address){
            calls.push({ method, params, key, address });
            if(down.has(address)) throw new Error('hub down');
            return { accepted: true };
        }),
        pushPriceRound(payload){
            return this.call('pushpriceround', payload, this.apiKey);
        },
        retractPriceRange(coin, first, last, generation){
            let params = { source_chain: coin, from_action_index: first };
            if(last != null) params.to_action_index = last;
            if(generation != null) params.retraction_generation = generation;
            return this.call('pushpricereorg', params, this.reorgApiKey);
        }
    };

    let indexerDb = {
        markHubPushDelivered: sinon.stub().callsFake(async id => deliveredTo.delete(id)),
        recordHubPushAttempt: sinon.stub().resolves(),
        deferHubPush: sinon.stub().resolves(),
        poolQuery: sinon.stub().callsFake(async function(sql, params){
            if(/SELECT delivered_to FROM pending_hub_pushes/.test(sql)){
                return [{ delivered_to: JSON.stringify(deliveredTo.get(params[0]) || []) }];
            }
            if(/SET delivered_to = JSON_ARRAY_APPEND/.test(sql)){
                let address = params[0];
                let rowId = params[1];
                let addresses = deliveredTo.get(rowId) || [];
                if(!addresses.includes(address)) addresses.push(address);
                deliveredTo.set(rowId, addresses);
                return { affectedRows: 1 };
            }
            throw new Error('unexpected SQL: ' + sql);
        })
    };

    return {
        indexer: {
            hubClient,
            indexerDb,
            hubSelector: { status: () => ({ candidates: candidates.slice(), trusted: trusted.slice() }) }
        },
        calls,
        deliveredTo,
        setCandidates(next){ candidates = next.slice(); trusted = next.slice(); }
    };
}

function makeDrainWorld(rowCount){
    let clock = 1700000000000;
    let rows = new Map();
    for(let id = 1; id <= rowCount; id++) rows.set(id, {
        id, push_type: 'oracle_price', payload: JSON.stringify({ n: id }),
        attempts: 0, last_attempted_at: null, status: 'pending', delivered: []
    });
    let reached = new Set();
    let selector = { status: () => ({ current: 'http://hub-a', pinned: false,
        candidates: ['http://hub-a', 'http://hub-b'], trusted: ['http://hub-a', 'http://hub-b'] }),
    current: () => 'http://hub-a' };
    let hubClient = {
        enabled: true, hubUrl: 'http://hub-a', apiKey: 'key', reorgApiKey: 'key',
        async call(method, params, key, address){
            if(address === 'http://hub-a')
                throw Object.assign(new Error('slow down'), { rateLimited: true, retryAfterMs: 600000 });
            reached.add(params.n);
            return { accepted: true };
        },
        pushOraclePrice(payload){ return this.call('pushoracleprice', payload, this.apiKey, this.hubUrl); }
    };
    let indexerDb = {
        async getPendingHubPushes(limit, opts){
            let due = [...rows.values()].filter(row => row.last_attempted_at === null ||
                row.last_attempted_at <= clock - Math.min(opts.baseBackoffMs *
                    Math.pow(2, Math.min(Math.max(row.attempts, 1), 31) - 1), opts.maxBackoffMs));
            return due.slice(0, limit).map(row => ({ ...row,
                last_attempted_at: row.last_attempted_at === null ? null : new Date(row.last_attempted_at) }));
        },
        async deferHubPush(id, delaySeconds){ rows.get(id).last_attempted_at = clock + delaySeconds * 1000; },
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
    return { indexer: { hubClient, indexerDb, hubSelector: selector }, rows, reached,
        now: () => clock, advance: ms => { clock += ms; } };
}

function registerCoreFanoutTests(){
    it('delivers one queued row to both selector candidates', async function(){
        let fixture = makeFanoutIndexer(['http://hub-a', 'http://hub-b']);
        let queue = new HubPushQueue(fixture.indexer);

        await queue.attempt(makeRow({ id: 101 }));

        assert.deepStrictEqual(fixture.calls.map(call => call.address),
            ['http://hub-a', 'http://hub-b']);
        assert.strictEqual(fixture.indexer.indexerDb.markHubPushDelivered.calledWith(101), true);
        assert.strictEqual(fixture.deliveredTo.has(101), false);
    });

    it('keeps only the down hub delivery pending after the other hub acknowledges', async function(){
        let fixture = makeFanoutIndexer(['http://hub-a', 'http://hub-b'], ['http://hub-b']);
        let queue = new HubPushQueue(fixture.indexer);

        await queue.attempt(makeRow({ id: 102 }));

        assert.deepStrictEqual(fixture.deliveredTo.get(102), ['http://hub-a']);
        assert.strictEqual(fixture.indexer.indexerDb.recordHubPushAttempt.calledOnce, true);
        assert.strictEqual(fixture.indexer.indexerDb.markHubPushDelivered.callCount, 0);
    });

    it('stops a removed candidate from blocking row completion', async function(){
        let fixture = makeFanoutIndexer(['http://hub-a', 'http://hub-b'], ['http://hub-b']);
        let queue = new HubPushQueue(fixture.indexer);
        let row = makeRow({ id: 103 });
        await queue.attempt(row);

        fixture.setCandidates(['http://hub-a']);
        await queue.attempt(row);

        assert.strictEqual(fixture.indexer.indexerDb.markHubPushDelivered.calledWith(103), true);
        assert.strictEqual(fixture.deliveredTo.has(103), false);
    });
}

function registerFanoutKeyTests(){
    it('uses the reorg key for every reorg fan-out delivery', async function(){
        let fixture = makeFanoutIndexer(['http://hub-a', 'http://hub-b']);
        let queue = new HubPushQueue(fixture.indexer);
        let payload = { coin: 'BTC', action_index: 20, last_action_index: 25,
            retraction_generation: 4 };

        await queue.attempt(makeRow({ id: 104, push_type: 'price_retraction',
            payload: JSON.stringify(payload) }));

        assert.strictEqual(fixture.calls.length, 2);
        assert.deepStrictEqual(fixture.calls.map(call => call.key), ['reorg-key', 'reorg-key']);
        assert.deepStrictEqual(fixture.calls.map(call => call.address),
            ['http://hub-a', 'http://hub-b']);
    });

    it('keeps pinned selector mode on the existing single-hub path', async function(){
        let fixture = makeFanoutIndexer(['http://hub-a']);
        fixture.indexer.hubSelector.status = () => ({
            pinned: true,
            candidates: ['http://hub-a']
        });
        let queue = new HubPushQueue(fixture.indexer);

        await queue.attempt(makeRow({ id: 105 }));

        assert.strictEqual(fixture.indexer.hubClient.call.calledOnce, true);
        assert.strictEqual(fixture.indexer.indexerDb.poolQuery.callCount, 0);
        assert.strictEqual(fixture.indexer.indexerDb.markHubPushDelivered.calledWith(105), true);
    });

    it('settles against configured hubs without sending keys to learned hubs', async function(){
        let fixture = makeFanoutIndexer(
            ['http://seed', 'http://learned'], [], ['http://seed']);
        let queue = new HubPushQueue(fixture.indexer);

        await queue.attempt(makeRow({ id: 106 }));

        assert.deepStrictEqual(fixture.calls.map(call => call.address), ['http://seed']);
        assert.strictEqual(fixture.indexer.indexerDb.markHubPushDelivered.calledWith(106), true);
    });
}

function registerFanoutHoldTests(){
    it('holds a rate-limited address without parking delivery to another hub', async function(){
        let fixture = makeFanoutIndexer(['http://hub-a', 'http://hub-b']);
        let queue = new HubPushQueue(fixture.indexer);
        fixture.indexer.hubClient.call.callsFake(async(method, params, key, address) => {
            fixture.calls.push({ method, params, key, address });
            if(address === 'http://hub-a')
                throw Object.assign(new Error('slow down'), { rateLimited: true, retryAfterMs: 600000 });
            return { accepted: true };
        });

        await queue.attempt(makeRow({ id: 107 }));

        assert.deepStrictEqual(fixture.calls.map(call => call.address),
            ['http://hub-a', 'http://hub-b']);
        assert.deepStrictEqual(fixture.deliveredTo.get(107), ['http://hub-b']);
        assert.strictEqual(fixture.indexer.indexerDb.deferHubPush.calledWith(107), true);
        assert.strictEqual(fixture.indexer.indexerDb.recordHubPushAttempt.called, false);
        assert.strictEqual(queue._throttledUntilMs, 0);
    });

    it('drains beyond a full batch while one address remains held', async function(){
        let world = makeDrainWorld(60);
        sinon.stub(Date, 'now').callsFake(world.now);
        let queue = new HubPushQueue(world.indexer, { intervalMs: 30000, baseBackoffMs: 30000,
            maxBackoffMs: 600000, batchSize: 50 });

        await queue.drain();
        world.advance(31000);
        await queue.drain();

        assert.strictEqual(world.reached.size, 60);
        assert.deepStrictEqual([...world.reached].slice(-10), [51, 52, 53, 54, 55, 56, 57, 58, 59, 60]);
        assert.strictEqual(world.rows.size, 60, 'held hub still keeps every row pending');
    });

    it('stops between candidate calls when rollback pauses the queue', async function(){
        let fixture = makeFanoutIndexer(['http://hub-a', 'http://hub-b']);
        let queue = new HubPushQueue(fixture.indexer);
        fixture.indexer.hubClient.call.callsFake(async(method, params, key, address) => {
            fixture.calls.push({ method, params, key, address });
            queue.paused = true;
            return { accepted: true };
        });

        await queue.attempt(makeRow({ id: 108 }));

        assert.deepStrictEqual(fixture.calls.map(call => call.address), ['http://hub-a']);
        assert.strictEqual(fixture.indexer.indexerDb.recordHubPushAttempt.called, false);
        assert.strictEqual(fixture.indexer.indexerDb.deferHubPush.called, false);
    });
}

describe('HubPushQueue per-hub fan-out', function(){
    afterEach(function(){ sinon.restore(); });
    registerCoreFanoutTests();
    registerFanoutKeyTests();
    registerFanoutHoldTests();
});
