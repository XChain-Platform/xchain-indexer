// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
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
const AddressRetry = require('../../../../src/hub/hub_push_queue/address_retry.js');
const { makeIndexer, makeRow } = require('./helpers/fixtures.js');

const SEEDS = ['http://seed-a', 'http://seed-b'];

function seedsWithApiUrl(current){
    return { current: current || SEEDS[0], pinned: false, candidates: SEEDS.slice(),
        trusted: SEEDS.concat(['http://api-only']) };
}

function makeKeyedIndexer(status){
    let calls = [];
    let delivered = new Map();
    let hubClient = {
        enabled: true, hubUrl: SEEDS[0], apiKey: 'push-key', reorgApiKey: 'reorg-key',
        async call(method, params, key, address){
            calls.push(address);
            return { accepted: true };
        },
        pushOraclePrice(payload){ return this.call('pushoracleprice', payload, this.apiKey); }
    };
    let indexerDb = {
        markHubPushDelivered: sinon.stub().resolves(),
        recordHubPushAttempt: sinon.stub().resolves(),
        deferHubPush: sinon.stub().resolves(),
        async poolQuery(sql, params){
            if(/SELECT delivered_to/.test(sql))
                return [{ delivered_to: JSON.stringify(delivered.get(params[0]) || []) }];
            if(/JSON_ARRAY_APPEND/.test(sql)){
                let list = delivered.get(params[1]) || [];
                if(!list.includes(params[0])) list.push(params[0]);
                delivered.set(params[1], list);
                return { affectedRows: 1 };
            }
            throw new Error('unexpected SQL: ' + sql);
        }
    };
    let hubSelector = { status: () => status, current: () => status.current };
    return { indexer: { hubClient, indexerDb, hubSelector }, calls };
}

describe('HubPushQueue configured delivery set', function(){
    afterEach(function(){ sinon.restore(); });

    it('delivers durable rows to configured candidates only, never to a non-candidate HUB_API_URL', async function(){
        let fixture = makeKeyedIndexer(seedsWithApiUrl());
        let queue = new HubPushQueue(fixture.indexer);

        await queue.attempt(makeRow({ id: 201, push_type: 'oracle_price' }));

        assert.deepStrictEqual(fixture.calls, SEEDS);
        assert.strictEqual(fixture.indexer.indexerDb.markHubPushDelivered.calledWith(201), true);
    });

    it('counts only configured candidates when deciding whether early rows need fan-out', function(){
        let learnedOnly = { pinned: false, candidates: ['http://seed-a', 'http://learned'],
            trusted: ['http://seed-a', 'http://api-only'] };
        assert.strictEqual(AddressRetry.needsDeferredFanout({ hubSelector: { status: () => learnedOnly } }), false);
        assert.strictEqual(AddressRetry.needsDeferredFanout({ hubSelector: { status: () => seedsWithApiUrl() } }), true);
    });

    it('binds a live send to a configured candidate while the selector follows a learned hub', function(){
        let status = { current: 'http://learned', pinned: false,
            candidates: ['http://learned', 'http://seed-a'], trusted: ['http://seed-a'] };
        let fixture = makeKeyedIndexer(status);
        let queue = new HubPushQueue(fixture.indexer);

        let target = queue.hubPushDeliveries.liveDeliveryTarget(fixture.indexer.hubClient);

        assert.strictEqual(target.address, 'http://seed-a');
        assert.strictEqual(target.client.hubUrl, 'http://seed-a');
    });

    it('stops a single-hub drain between rows once rollback pauses the queue', async function(){
        let rows = [makeRow({ id: 301 }), makeRow({ id: 302 }), makeRow({ id: 303 })];
        let queue;
        let indexer = makeIndexer({
            pushPriceRound: sinon.stub().callsFake(async function(){ queue.paused = true; })
        });
        indexer.indexerDb.getPendingHubPushes.resolves(rows);
        queue = new HubPushQueue(indexer, { batchSize: 3 });

        let result = await queue.drain();

        assert.strictEqual(indexer.hubClient.pushPriceRound.callCount, 1);
        assert.deepStrictEqual(indexer.indexerDb.markHubPushDelivered.args, [[301]]);
        assert.strictEqual(result, undefined, 'a paused drain asks for no continuation');
    });
});
