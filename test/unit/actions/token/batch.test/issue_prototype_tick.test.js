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
// BATCH aggregate gas pre-check against an ISSUE whose TICK is spelled like an
// Object.prototype member. The price memo is gated on the anchor row root row,
// armed here through its own regtest variable. Part of the Batch suite; see
// ../batch.test.js.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData } = require('../../../../fixtures/mocks');
const { SOURCE, useBatchHarness } = require('./helpers/batch_harness.js');

const Batch = require('../../../../../src/actions/batch/index.js');

const ENV = 'XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION';
const HEIGHT = 100;
const TOP_FEE = '1.00000000';
const PROTOTYPE_TICKS = ['constructor', '__proto__', 'hasOwnProperty', 'toString'];

let indexer, actionsCtx, handler;
const bind = (h) => { ({ indexer, actionsCtx, handler } = h); };

function children(n) {
    const out = [];
    for (let i = 1; i <= n; i++) out.push('ISSUE|0|JDOG.' + i);
    return out;
}

// Same gate set as the aggregate gas suite, with BATCH_ISSUANCE_LIMITS on.
async function run(commands, balance, blockIndex) {
    const known = ['BATCH', 'SEND', 'ISSUE', 'MINT', 'ISSUANCE_FEE', 'UNIFIED_FEES'];
    actionsCtx.protocolChanges.isEnabled = sinon.stub().callsFake(async (name) => {
        if (name === 'BATCH_SUBACTION_NORMALIZATION') return true;
        if (name === 'BATCH_ISSUANCE_LIMITS') return true;
        return known.includes(name);
    });
    handler = new Batch(actionsCtx);
    const data = createBaseData({
        ACTION:  'BATCH',
        FORMAT:  0,
        SOURCE,
        BLOCK_INDEX: blockIndex,
        TX_DATA: 'BATCH|0|' + commands.join(';'),
    });
    indexer.indexerDb.isActionAllowed.resolves(true);
    indexer.indexerDb.getAddressBalances.resolves({ 1: balance });
    await handler.parse(['0'], data, null);
    return data;
}

describe('Batch @regression @tier3', function () {
    useBatchHarness(bind);

    let saved;
    beforeEach(function () {
        saved = process.env[ENV];
        process.env[ENV] = String(HEIGHT);
    });
    afterEach(function () {
        if (saved === undefined) delete process.env[ENV];
        else process.env[ENV] = saved;
    });

    describe('aggregate gas pre-check with a prototype-named ISSUE TICK', function () {
        it('collapses a no-gas batch led by such a TICK from the activation', async function () {
            const commands = ['ISSUE|0|constructor'].concat(children(3));

            const below = await run(commands, '0.00000000', HEIGHT - 1);
            assert.notStrictEqual(below['STATUS'], 'invalid: GAS (insufficient)', 'replayed verdict below the activation');
            assert.strictEqual(actionsCtx.processAction.callCount, 4, 'below the activation every sub-command runs');

            actionsCtx.processAction.resetHistory();
            const at = await run(commands, '0.00000000', HEIGHT);
            assert.strictEqual(at['STATUS'], 'invalid: GAS (insufficient)');
            assert.strictEqual(actionsCtx.processAction.callCount, 0);
        });

        it('prices every prototype-named TICK as a new issuance from the activation', async function () {
            for (const tick of PROTOTYPE_TICKS) {
                const data = await run(['ISSUE|0|' + tick].concat(children(2)), '0.00000000', HEIGHT);
                assert.strictEqual(data['STATUS'], 'invalid: GAS (insufficient)', tick);
            }
        });

        it('keeps an honest no-gas batch collapsed on both sides', async function () {
            const commands = ['ISSUE|0|JDOG'].concat(children(3));
            assert.strictEqual((await run(commands, '0.00000000', HEIGHT - 1))['STATUS'], 'invalid: GAS (insufficient)');
            assert.strictEqual((await run(commands, '0.00000000', HEIGHT))['STATUS'], 'invalid: GAS (insufficient)');
        });

        it('lets a funded batch led by such a TICK through on both sides', async function () {
            const commands = ['ISSUE|0|constructor'].concat(children(2));
            assert.strictEqual((await run(commands, TOP_FEE, HEIGHT - 1))['STATUS'], 'valid');
            assert.strictEqual((await run(commands, TOP_FEE, HEIGHT))['STATUS'], 'valid');
        });
    });
});
