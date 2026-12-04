// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const createHubSelector = require('../../../../src/hub/hub_db_sync/hub_selector.js');

function seededSelector(seeds, hubApiUrl) {
    return createHubSelector('testnet', {
        hubSeedUrls: seeds,
        hubApiUrl: hubApiUrl || '',
        randomInt: (max) => max - 1
    });
}

function registerAgeOutTests() {
    it('ages out a learned hub after three hub lists omit it but keeps seeds and the followed hub', function () {
        let selector = seededSelector('http://seed-a.test:10002,http://seed-b.test:10002');
        let followed = selector.current();
        selector.merge(['http://stale.test:10002', 'http://kept.test:10002']);
        for(let round = 0; round < 2; round++) selector.merge(['http://kept.test:10002']);
        assert.ok(selector.status().candidates.includes('http://stale.test:10002'));

        selector.merge(['http://kept.test:10002']);
        let status = selector.status();
        assert.strictEqual(status.current, followed);
        assert.deepStrictEqual(new Set(status.candidates), new Set([
            'http://seed-a.test:10002', 'http://seed-b.test:10002', 'http://kept.test:10002'
        ]));
    });

    it('keeps following a learned hub when an address listed before it ages out', function () {
        let selector = seededSelector('http://a.test:10002,http://b.test:10002');
        selector.merge(['http://stale.test:10002', 'http://kept.test:10002']);
        let order = selector.status().candidates;
        assert.ok(order.indexOf('http://stale.test:10002') < order.indexOf('http://kept.test:10002'));
        while(selector.current() !== 'http://kept.test:10002') selector.advance('walk to kept');

        for(let round = 0; round < 3; round++) selector.merge(['http://kept.test:10002']);

        assert.strictEqual(selector.current(), 'http://kept.test:10002');
        assert.ok(!selector.status().candidates.includes('http://stale.test:10002'));
    });

    it('never ages out the followed hub and resets a miss count when the hub is listed again', function () {
        let selector = seededSelector('http://seed.test:10002');
        selector.merge(['http://learned.test:10002']);
        selector.advance('follow the learned hub');
        assert.strictEqual(selector.current(), 'http://learned.test:10002');
        for(let round = 0; round < 4; round++) selector.merge(['http://other.test:10002']);
        assert.strictEqual(selector.current(), 'http://learned.test:10002');
        assert.ok(selector.status().candidates.includes('http://learned.test:10002'));

        for(let listed of [true, false, false, true, false, false])
            selector.merge([listed ? 'http://flaky.test:10002' : 'http://other.test:10002']);
        assert.ok(selector.status().candidates.includes('http://flaky.test:10002'));
    });
}

function registerCapTests() {
    it('caps the learned hub list while still admitting configured addresses', function () {
        let selector = seededSelector('http://seed.test:10002', 'http://api.test:10002');
        let rotating = Array.from({ length: 40 }, (_, i) => 'http://learned-' + i + '.test:10002');
        selector.merge(rotating.concat(['http://api.test:10002']));
        let status = selector.status();
        let learned = status.candidates.filter((address) => !status.trusted.includes(address));
        assert.strictEqual(learned.length, 32);
        assert.ok(status.candidates.includes('http://api.test:10002'));
        assert.ok(status.candidates.includes('http://seed.test:10002'));
    });

    it('keeps a rotating advertiser from growing the list past the cap across refreshes', function () {
        let selector = seededSelector('http://seed.test:10002');
        for(let round = 0; round < 20; round++){
            selector.merge(Array.from({ length: 10 }, (_, i) =>
                'http://rotating-' + round + '-' + i + '.test:10002'));
        }
        let status = selector.status();
        assert.ok(status.candidates.length <= 33, String(status.candidates.length));
        assert.ok(status.candidates.includes('http://seed.test:10002'));
    });
}

describe('hub selector learned hub bounds', function () {
    registerAgeOutTests();
    registerCapTests();
});
