'use strict';

/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 *********************************************************************/

const sinon = require('sinon');
const { stubGate } = require('../../../helpers/gate_modules.js');
const {
    assert, BS, makeKey, snapshotSet, makeSnapshot, makeCtx,
} = require('./helpers/setup.js');

const TICK_HARDENING_GATE = 'bridge_tick_hardening_activation.BRIDGE_TICK_HARDENING_ACTIVATION';
// Name a tick whose copy 'BTC.' plus 247 characters runs one past the 250 limit.
const OVERLONG_NAME = 'A'.repeat(247);

function overlongSnapshot(){
    const keys = [makeKey(), makeKey(), makeKey()];
    const row = makeSnapshot(keys, { row: { tick: OVERLONG_NAME } });
    const { ctx, state } = makeCtx({ validators: snapshotSet(keys), tokens: {} });
    ctx.config.MAX_TICK_LENGTH = 250;
    const reads = sinon.spy(ctx.indexerDb, 'getTickerId');
    return { row, ctx, state, reads };
}

describe('policy apply: unrepresentable bridged copy names', function(){
    afterEach(function(){ sinon.restore(); });

    it('refuses a snapshot whose copy name cannot be stored as terminal at the hardening gate', async function(){
        const { row, ctx, state, reads } = overlongSnapshot();

        const res = await BS.applyPolicySnapshot(row, ctx);
        assert.strictEqual(res.applied, false);
        assert.strictEqual(res.reason, BS.SETTLE_REASON.POLICY_NO_COPY);
        assert.strictEqual(res.terminal, true);
        assert.deepStrictEqual(state.injected, []);
        assert.strictEqual(reads.callCount, 0, 'no copy row lookup for a name that cannot exist');
    });

    it('keeps the unrepresentable snapshot non-terminal below the hardening gate', async function(){
        stubGate(sinon, TICK_HARDENING_GATE, false);
        const { row, ctx, reads } = overlongSnapshot();

        const res = await BS.applyPolicySnapshot(row, ctx);
        assert.strictEqual(res.applied, false);
        assert.strictEqual(res.reason, BS.SETTLE_REASON.POLICY_NO_COPY);
        assert.strictEqual(res.terminal, false);
        assert.ok(reads.callCount > 0, 'the historical path still looks the copy row up');
    });
});
