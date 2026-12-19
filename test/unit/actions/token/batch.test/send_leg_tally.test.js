// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// BATCH SEND wire legs counted together against the touched-key cap. Part of the Batch
// suite; see ../batch.test.js.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData } = require('../../../../fixtures/mocks');
const sendLegs = require('../../../../../src/actions/send/legs.js');
const gateRegistry = require('../../../../../src/consensus/gate_registry');
const { SOURCE, useBatchHarness } = require('./helpers/batch_harness.js');

const LIMIT = 'touched_key_cap_activation.MAX_TOUCHED_KEYS_PER_TX';
const ADDR = 'mjrCrhL4qjKo1oGYJb78Lp8GoBiF6yFTZM';
const CAPPED = { network: 'testnet', height: 200000 };
const UNCAPPED = [
    { network: 'mainnet', height: 981500 },
    { network: 'testnet', height: 5418100 },
];
const LARGE_COUNTS = [1001, 8000, 20000];

let indexer, actionsCtx, handler;
const bind = (h) => { ({ indexer, actionsCtx, handler } = h); };

// A FORMAT 1 SEND sub-command of `legs` legs of TEST to one address.
function send(legs){
    const fields = ['SEND', '1', 'TEST'];
    for(let i = 0; i < legs; i++) fields.push('1', ADDR);
    fields.push('memo');
    return fields.join('|');
}

async function run(commands, { network = 'regtest', height = 100 } = {}){
    indexer.config.NETWORK = network;
    indexer.config.COIN = 'BTC';
    indexer.indexerDb.isActionAllowed.resolves(true);
    indexer.indexerDb.getAddressBalances.resolves({ 1: '1000000' });
    const data = createBaseData({
        ACTION: 'BATCH', FORMAT: 0, SOURCE, BLOCK_INDEX: height,
        TX_DATA: 'BATCH|0|' + commands.join(';'),
    });
    await handler.parse(['0'], data, null);
    return data;
}

describe('BATCH SEND leg tally @regression @tier3', function () {
    useBatchHarness(bind);

    it('refuses a BATCH whose SEND sub-commands carry more legs than the cap together', async function () {
        const half = gateRegistry.get(LIMIT) / 2 + 1;
        const data = await run([send(half), send(half)], CAPPED);
        assert.strictEqual(data.STATUS, 'invalid: BATCH (too many legs)');
        assert.strictEqual(indexer.indexerDb.createBatch.firstCall.args[0].STATUS, 'invalid: BATCH (too many legs)');
    });

    it('admits SEND sub-commands that together carry exactly the cap', async function () {
        const half = gateRegistry.get(LIMIT) / 2;
        const data = await run([send(half), send(half)], CAPPED);
        assert.notStrictEqual(data.STATUS, 'invalid: BATCH (too many legs)');
    });

    it('counts malformed SEND sub-commands without throwing', async function () {
        const junk = ['SEND', 'send|', 'SEND|zz|TEST|1', 'SEND|999|a|b|c', 'SEND|"2"|x', 'SEND|1|||||', 'xfer|0|TEST|1|' + ADDR];
        const reader = sinon.spy(sendLegs, 'pushSendLegs');
        try {
            const data = await run(junk, CAPPED);
            assert.notStrictEqual(data.STATUS, 'invalid: BATCH (too many legs)');
            assert.ok(indexer.indexerDb.createBatch.calledOnce, 'the BATCH is recorded');
            assert.ok(reader.thisValues.filter((self) => self === null).length >= 6, 'the tally read every SEND');
        } finally {
            reader.restore();
        }
    });

    it('leaves the same BATCH to its sub-commands below the testnet activation', async function () {
        const half = gateRegistry.get(LIMIT) / 2 + 1;
        const data = await run([send(half), send(half)], { network: 'testnet', height: 166099 });
        assert.notStrictEqual(data.STATUS, 'invalid: BATCH (too many legs)');
    });

    for(const venue of UNCAPPED){
        for(const count of LARGE_COUNTS){
            it('dispatches ' + count + ' SEND legs on uncapped ' + venue.network, async function () {
                const data = await run([send(count)], venue);
                assert.strictEqual(data.STATUS, 'valid');
                assert.strictEqual(actionsCtx.processAction.callCount, 1);
                assert.strictEqual(actionsCtx.processAction.firstCall.args[1].length, count * 2 + 3);
            });
        }
    }
});
