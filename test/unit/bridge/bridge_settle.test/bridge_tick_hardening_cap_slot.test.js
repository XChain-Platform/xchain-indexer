/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const sinon = require('sinon');
const PC = require('../../../../src/consensus/bridge_proof_client.js');
const { stubGate } = require('../../../helpers/gate_modules.js');
const { BS, makeKey, buildProof, makeTransfer, snapshotSet, makeCtx, captureConsole } =
    require('./helpers/settle_fixtures.js');

const KEY = 'bridge_tick_hardening_activation.BRIDGE_TICK_HARDENING_ACTIVATION';

describe('bridge_settle: unrepresentable copy ticks and the transfer cap', function () {
    let realBuild;

    beforeEach(function () {
        realBuild = PC.buildEscrowProof;
        PC.buildEscrowProof = async (row) => buildProof('100.00000000', row.tick);
    });

    afterEach(function () {
        PC.buildEscrowProof = realBuild;
        sinon.restore();
    });

    function scenario(active){
        stubGate(sinon, KEY, active);
        const keys = [makeKey(), makeKey(), makeKey()];
        const badTick = 'A'.repeat(247);
        const rows = Array.from({ length: 25 }, (_, i) => makeTransfer(keys, {
            transfer_id: String(i).padStart(64, '0'), tick: badTick, decimals: 8
        }));
        const good = makeTransfer(keys, { transfer_id: 'f'.repeat(64), src_action_index: 9000 });
        const made = makeCtx({ coin: 'DOGE', validators: snapshotSet(keys),
            mirrorTransfers: rows.concat([good]), tokens: { XCHAIN: { TICK_ID: 7, DECIMALS: 8, SUPPLY: '0' } } });
        made.ctx.indexerDb.getAppliedPolicySnapshot = async () => null;
        return { good, ctx: made.ctx, state: made.state };
    }

    it('settles the good row behind 25 unrepresentable ticks after activation', async function () {
        const { good, ctx, state } = scenario(true);
        let applied;
        await captureConsole(async () => { applied = await BS.processBridgeSettlePass(ctx); });
        assert.deepStrictEqual(applied.transfers, [good.transfer_id]);
        assert.strictEqual(state.credits.length, 1);
    });

    it('preserves the legacy cap starvation below activation', async function () {
        const { ctx, state } = scenario(false);
        let applied;
        await captureConsole(async () => { applied = await BS.processBridgeSettlePass(ctx); });
        assert.deepStrictEqual(applied.transfers, []);
        assert.strictEqual(state.credits.length, 0);
    });
});
