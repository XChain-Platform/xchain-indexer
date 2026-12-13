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
// BATCH SEND sub-commands with a missing DESTINATION, through the real split and normalization,
// then the real SEND handler over an in-memory ledger. Part of the Batch suite; see ../batch.test.js.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData } = require('../../../../fixtures/mocks');
const { getLogger } = require('../../../../../src/observability/index.js');
const { stubGate } = require('../../../../helpers/gate_modules.js');
const { useBatchHarness } = require('./helpers/batch_harness.js');
const { makeLedgerWorld } = require('../../send/helpers/ledger_world.js');

const GATE = 'send_required_fields_activation.SEND_REQUIRED_FIELDS_ACTIVATION';
const REFUSED = 'invalid: DESTINATION (required)';

let indexer, actionsCtx, handler;
const bind = (h) => { ({ indexer, actionsCtx, handler } = h); };

// Run one BATCH whose SEND sub-commands settle in `world`. Returns the legs each SEND settled.
async function run(world, commands){
    const sends = [];
    actionsCtx.processAction = async (action, params, data) => {
        assert.strictEqual(action, 'SEND');
        sends.push((await world.runSend(params, data['FORMAT'])).legs);
    };
    indexer.indexerDb.isActionAllowed.resolves(true);
    const wire = commands.map((c) => c.replace(/B/g, world.addr(1))).join(';');
    const data = createBaseData({ ACTION: 'BATCH', FORMAT: 0, SOURCE: world.SOURCE, BLOCK_INDEX: 100,
        TX_DATA: 'BATCH|0|' + wire });
    await handler.parse(['0'], data, null);
    assert.strictEqual(data.STATUS, 'valid', 'the BATCH itself is valid and dispatches');
    return sends;
}

describe('BATCH SEND sub-commands with a missing DESTINATION @regression @tier1', function () {
    useBatchHarness(bind);
    beforeEach(function () { sinon.stub(getLogger(), 'info'); });

    it('refuses absent and empty destinations in every SEND format and settles the rest', async function () {
        const world = makeLedgerWorld();
        const sends = await run(world, [
            'SEND|0|FOO|1', 'SEND|0|FOO|1|', 'SEND|2|FOO|1|B|FOO|1', 'SEND|2|FOO|1|B|FOO|1|',
            'SEND|3|FOO|1|B|m|FOO|1', 'SEND|3|FOO|1|B|m|FOO|1|', 'SEND|1|FOO|1|B|1|', 'SEND|FOO|1|', 'SEND|FOO|1']);
        assert.deepStrictEqual(sends, [[REFUSED], [REFUSED], ['valid', REFUSED], ['valid', REFUSED],
            ['valid', REFUSED], ['valid', REFUSED], ['valid', REFUSED], [REFUSED], [REFUSED]]);
        assert.deepStrictEqual(world.credits().filter((c) => c.address === null), []);
        assert.ok(!world.interned().includes('undefined'));
        assert.strictEqual(world.balanceOf(world.SOURCE), '95');
        assert.strictEqual(await world.closeBlock(), null);
    });

    it('still refuses the empty destination below the required-fields gate', async function () {
        stubGate(sinon, GATE, false);
        const world = makeLedgerWorld();
        const sends = await run(world, ['SEND|0|FOO|1|', 'SEND|2|FOO|1|B|FOO|1|', 'SEND|FOO|1|']);
        assert.deepStrictEqual(sends, [[REFUSED], ['valid', REFUSED], [REFUSED]]);
        assert.deepStrictEqual(world.credits().filter((c) => c.address === null), []);
        assert.strictEqual(await world.closeBlock(), null);
    });

    it('keeps the legacy verdict for an absent destination below the required-fields gate', async function () {
        stubGate(sinon, GATE, false);
        const world = makeLedgerWorld();
        const sends = await run(world, ['SEND|0|FOO|1']);
        assert.deepStrictEqual(sends, [['valid']]);
        assert.deepStrictEqual(world.credits().map((c) => c.address), ['undefined']);
    });
});
