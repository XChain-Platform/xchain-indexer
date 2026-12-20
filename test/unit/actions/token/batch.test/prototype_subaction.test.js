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
// BATCH sub-commands whose ACTION is spelled like an Object.prototype member. The per-ACTION
// tally is a plain object, but every write to it is one level deep, so such a name can only
// shadow or re-parent the local tally; the activation scan refuses it either way. Part of the
// Batch suite; see ../batch.test.js.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData } = require('../../../../fixtures/mocks');
const { SOURCE, useBatchHarness } = require('./helpers/batch_harness.js');

const Batch = require('../../../../../src/actions/batch/index.js');

let indexer, actionsCtx, handler;
const bind = (h) => { ({ indexer, actionsCtx, handler } = h); };

const ADDR = 'mjrCrhL4qjKo1oGYJb78Lp8GoBiF6yFTZM';
const MEMBER_ACTIONS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty'];

function sharedNames() {
    return [Object.prototype, Object, Function.prototype].map((o) => Object.getOwnPropertyNames(o).sort());
}

// Judge one BATCH of a MESSAGE and two sub-commands named `member`, with the normalization
// gate set to gateOn.
async function judge(member, gateOn) {
    const known = ['BATCH', 'MESSAGE'];
    actionsCtx.protocolChanges.isEnabled = sinon.stub().callsFake(async (name) => {
        if (name === 'BATCH_SUBACTION_NORMALIZATION') return gateOn;
        return known.includes(name);
    });
    handler = new Batch(actionsCtx);
    indexer.indexerDb.isActionAllowed.resolves(true);
    const data = createBaseData({
        ACTION: 'BATCH', FORMAT: 0, SOURCE,
        TX_DATA: 'BATCH|0|MESSAGE|2|' + ADDR + '|deadbeef;' + member + '|0;' + member + '|0',
    });
    await handler.parse(['0'], data, null);
    return { status: data['STATUS'], dispatched: actionsCtx.processAction.callCount };
}

describe('Batch @regression @tier3', function () {
    useBatchHarness(bind);

    describe('a sub-command ACTION named like an Object.prototype member', function () {
        it('is refused as an unknown ACTION and writes no shared object, either side of normalization', async function () {
            const before = sharedNames();
            for (const gateOn of [false, true]) {
                for (const member of MEMBER_ACTIONS) {
                    const verdict = await judge(member, gateOn);
                    assert.deepStrictEqual(verdict, { status: 'invalid: ACTION (unknown)', dispatched: 0 },
                        member + ' gate ' + gateOn);
                }
            }
            assert.deepStrictEqual(sharedNames(), before);
            assert.strictEqual(Object.prototype.constructor, Object);
        });
    });
});
