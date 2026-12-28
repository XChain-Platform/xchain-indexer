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

const { getLogger } = require('../../../../src/observability/index.js');
const gateRegistry = require('../../../../src/consensus/gate_registry');
const { destination, runCappedSend } = require('./helpers/capped_send_world.js');

const GATE = 'touched_key_cap_activation.TOUCHED_KEY_CAP_ACTIVATION';
const BULK_GATE = 'malformed_send_bulk_activation.MALFORMED_SEND_BULK_ACTIVATION';
const LIMIT = 'touched_key_cap_activation.MAX_TOUCHED_KEYS_PER_TX';
const BELOW = { network: 'testnet', height: 166099 };
const CAPPED = { network: 'testnet', height: 167000 };
const UNCAPPED = [
    { network: 'mainnet', height: 981500 },
    { network: 'testnet', height: 167500 },
];
const LARGE_COUNTS = [1001, 8000, 20000];

function limit(){
    return gateRegistry.get(LIMIT);
}

function destinations(count){
    return Array.from({ length: count }, (_, i) => destination(i));
}

function insertsInto(result, table){
    return result.statements.filter((sql) => sql.startsWith('INSERT INTO ' + table)).length;
}

describe('SEND touched-key cap @regression @tier1', function () {
    beforeEach(function () { sinon.stub(getLogger(), 'info'); });
    afterEach(function () { sinon.restore(); });

    it('settles a SEND of exactly the cap on the batched path', async function () {
        const result = await runCappedSend(destinations(limit()));
        assert.strictEqual(result.status, 'valid');
        assert.strictEqual(result.rows.length, 1000);
        assert.ok(result.rows.every((row) => row.status === 'valid'));
        assert.strictEqual(insertsInto(result, 'credits'), 2);
    });

    it('records a SEND of more legs than a stored position can count', async function () {
        this.timeout(30000);
        const params = ['1', 'TEST'];
        for(let i = 0; i < 65538; i++) params.push('', 'x');
        const result = await runCappedSend([], { network: 'mainnet', height: 981500, params: params.concat('') });
        assert.strictEqual(result.rows.length, 65538);
        assert.deepStrictEqual(result.rows.slice(65533).map((row) => row.ordinal), [65533, 65534, 65535, 65535, 65535]);
    });

    it('refuses a SEND one leg over the cap as a whole, recording one refused leg', async function () {
        const result = await runCappedSend(destinations(limit() + 1), CAPPED);
        assert.strictEqual(result.status, 'invalid: SEND (too many legs)');
        assert.deepStrictEqual(result.rows.map((row) => row.status), ['invalid: SEND (too many legs)']);
        assert.strictEqual(insertsInto(result, 'credits'), 0);
        assert.strictEqual(insertsInto(result, 'debits'), 0);
    });

    it('settles the same over-cap SEND whole below the testnet activation', async function () {
        assert.strictEqual(gateRegistry.activeAt(GATE, BELOW.network, 'BTC', BELOW.height, null), false);
        const result = await runCappedSend(destinations(limit() + 1), BELOW);
        assert.strictEqual(result.status, 'valid');
        assert.strictEqual(result.rows.length, 1001);
    });

    for(const venue of UNCAPPED){
        for(const count of LARGE_COUNTS){
            it('applies ' + count + ' recipients on uncapped ' + venue.network, async function () {
                const result = await runCappedSend(destinations(count), venue);
                assert.strictEqual(result.status, 'valid');
                assert.strictEqual(result.rows.length, count);
                assert.strictEqual(insertsInto(result, 'sends'), Math.ceil(count / 500));
                assert.strictEqual(insertsInto(result, 'credits'), Math.ceil(count / 500));
            });
        }
    }
});

describe('SEND malformed destinations under the bulk-path gate @regression @tier1', function () {
    beforeEach(function () { sinon.stub(getLogger(), 'info'); });
    afterEach(function () { sinon.restore(); });

    it('keeps the batched path with malformed destinations, refusing only those legs', async function () {
        const legs = [destination(0), 'not-an-address', destination(1), 'x'.repeat(130)];
        const result = await runCappedSend(legs);
        assert.deepStrictEqual(result.perLegSends, []);
        assert.strictEqual(insertsInto(result, 'sends'), 1);
        assert.deepStrictEqual(result.rows.map((row) => row.status), [
            'valid', 'invalid: DESTINATION (format)', 'valid', 'invalid: DESTINATION (format)']);
        assert.strictEqual(result.rows[1].destinationId, null);
        assert.strictEqual(result.rows[3].destinationId, null);
        assert.deepStrictEqual(result.minted, [destination(0), destination(1)]);
        assert.strictEqual(result.db.getAddressPreferences.callCount, 0);
    });

    it('re-parses malformed destinations by their missing id, minting none', async function () {
        const legs = [destination(0), 'not-an-address', destination(1)];
        const result = await runCappedSend(legs, { reparse: true });
        assert.deepStrictEqual(result.rows, []);
        assert.deepStrictEqual(result.perLegSends.map((row) => row.DESTINATION), [destination(0), destination(1)]);
        assert.deepStrictEqual(result.unregisteredSends, [
            { DESTINATION: 'not-an-address', STATUS: 'invalid: DESTINATION (format)', ordinal: 1 }]);
    });

    it('matches an unregistered leg by its wire position and NULL id, never resolving its address', async function () {
        const { createUnregisteredSend } = require('../../../../src/db/sends/index.js');
        for(const stored of [[{ action_index: 7000 }], []]){
            const db = { normalizeDataValues: (row) => row, createTicker: sinon.stub().resolves(1),
                createMemo: sinon.stub().resolves(null), createStatus: sinon.stub().resolves(4),
                createAddress: sinon.stub().rejects(new Error('no address id for a malformed leg')),
                doQuery: sinon.stub().onFirstCall().resolves(stored).resolves([]) };
            await createUnregisteredSend.call(db, { ACTION_INDEX: 7000, TICK: 'TEST', AMOUNT: '1', DESTINATION: 'x', MEMO: null, STATUS: 's' }, 3);
            const [lookup, write] = db.doQuery.getCalls().map((call) => call.args);
            assert.match(lookup[0], /leg_ordinal=\? AND .*destination_id IS NULL/);
            assert.deepStrictEqual(lookup[1], [7000, 3, 1, '1']);
            assert.match(write[0], stored.length ? /^UPDATE sends .*leg_ordinal=\? .*destination_id IS NULL/ : /^INSERT INTO sends .*VALUES \(\?, NULL,/);
            assert.strictEqual(write[1].at(-1), stored.length ? '1' : 3);
            assert.strictEqual(db.createAddress.callCount, 0);
        }
    });

    it('settles malformed destinations leg by leg below the testnet activation', async function () {
        assert.strictEqual(gateRegistry.activeAt(BULK_GATE, BELOW.network, 'BTC', BELOW.height, null), false);
        const legs = [destination(0), 'not-an-address', destination(1)];
        const result = await runCappedSend(legs, BELOW);
        assert.deepStrictEqual(result.rows, []);
        assert.deepStrictEqual(result.perLegSends.map((row) => row.STATUS), [
            'valid', 'invalid: DESTINATION (format)', 'valid']);
    });

    it('settles a leg with no destination leg by leg above the gate', async function () {
        assert.strictEqual(gateRegistry.activeAt(BULK_GATE, 'regtest', 'BTC', 100, null), true);
        const result = await runCappedSend([], { params: ['0', 'TEST', '1'], format: 0 });
        assert.deepStrictEqual(result.rows, []);
        assert.strictEqual(result.perLegSends.length, 1);
    });
});
