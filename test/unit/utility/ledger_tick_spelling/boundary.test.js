'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// Both ledger writers read the key merge row at the writer's own block index and
// configuration. With the row held at a test height, the block below it keeps the
// legacy outcome and the block at it merges.

const assert = require('assert');
const sinon = require('sinon');
const gateRegistry = require('../../../../src/consensus/gate_registry');
const Send = require('../../../../src/actions/send/index.js');
const { FOO_ID, ledgerWorld, held } = require('./helpers/ledger_world.js');

const KEY = 'ledger_key_merge_activation.LEDGER_KEY_MERGE_ACTIVATION';
const HEIGHT = 500;

function holdRowAt(reads){
    const activeAt = gateRegistry.activeAt.bind(gateRegistry);
    return sinon.stub(gateRegistry, 'activeAt').callsFake((key, network, coin, height, time) => {
        if(key !== KEY) return activeAt(key, network, coin, height, time);
        reads.push([network, coin, height]);
        return Number(height) >= HEIGHT;
    });
}

async function sharedWriter(blockIndex){
    const db = ledgerWorld({ blockIndex });
    await db.util.processTransactionLedgerChanges(db, { ACTION_INDEX: 1 },
        [['FOO', '10', 'B'], ['foo', '1', 'C']], [['FOO', '10', 'S'], ['foo', '1', 'S']], []);
    return db;
}

async function bulkSend(blockIndex){
    const db = ledgerWorld({ blockIndex });
    const util = Object.create(db.util);
    util.processDispenserSends = async () => {};
    const handler = Object.assign(Object.create(Send.prototype),
        { indexerDb: db, util, config: db.config, actions: {}, mapper: { createMappings: async () => {} } });
    const addressIds = new Map();
    for(const name of ['S', 'B', 'C']) addressIds.set(name, await db.createAddress(name));
    const info = { TICK_ID: FOO_ID, DECIMALS: 8, TICK: 'FOO' };
    await Send.prototype.finishSend.call(handler, { ACTION_INDEX: 1, SOURCE: 'S', BLOCK_INDEX: blockIndex }, {
        bulk: true, ticks: { FOO: info, foo: info }, addressIds, sendRows: [],
        credits: [['FOO', '10', 'B'], ['foo', '1', 'C']], debits: [['FOO', '10', 'S'], ['foo', '1', 'S']]
    });
    return db;
}

describe('ledger writers: the key merge row at its activation height', function () {
    let reads;
    beforeEach(function () { reads = []; holdRowAt(reads); });
    afterEach(function () { sinon.restore(); });

    it('the shared writer keeps the legacy row handling one block below the height', async function () {
        const db = await sharedWriter(HEIGHT - 1);
        assert.deepStrictEqual(held(db, 'debits', 'S', FOO_ID), { rows: 1, amount: 1 });
        assert.deepStrictEqual(reads, [['regtest', 'BTC', HEIGHT - 1]]);
    });

    it('the shared writer merges at the height', async function () {
        const db = await sharedWriter(HEIGHT);
        assert.deepStrictEqual(held(db, 'debits', 'S', FOO_ID), { rows: 1, amount: 11 });
    });

    it('the bulk SEND writer keeps one row per spelling one block below the height', async function () {
        const db = await bulkSend(HEIGHT - 1);
        assert.deepStrictEqual(held(db, 'debits', 'S', FOO_ID), { rows: 2, amount: 11 });
        assert.ok(reads.length > 0 && reads.every((r) => r[2] === HEIGHT - 1), JSON.stringify(reads));
    });

    it('the bulk SEND writer merges at the height', async function () {
        const db = await bulkSend(HEIGHT);
        assert.deepStrictEqual(held(db, 'debits', 'S', FOO_ID), { rows: 1, amount: 11 });
    });
});
