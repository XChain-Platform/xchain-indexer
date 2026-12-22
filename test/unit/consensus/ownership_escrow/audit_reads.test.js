// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const sinon = require('sinon');
const auditMethods = require('../../../../src/db/tokens/ownership_escrow_audit.js');
const coinpayMethods = require('../../../../src/db/coinpays/index.js');

describe('ownership escrow audit reads @tier1', function () {
    afterEach(() => sinon.restore());

    it('maps ambiguous native roles from the pending COINPAY query', async function () {
        const db = {
            config: { COIN: 'BTC' },
            doQuery: sinon.stub().resolves([{ tick: 'OWN', offer_action_index: 10,
                commitment_index: 15, ambiguous_role: 1 }])
        };
        const rows = await auditMethods.getPendingOwnershipCoinpayCommitments.call(db);
        assert.deepStrictEqual(rows, [{ tick: 'OWN', offer_action_index: 10,
            commitment_index: '15', commitment_type: 'coinpay', ambiguous_role: true }]);
        assert.match(db.doQuery.firstCall.args[0], /give_order\.give_tick_id IS NULL OR give_tk\.tick=\?/);
        assert.match(db.doQuery.firstCall.args[0], /get_order\.give_tick_id IS NULL OR get_tk\.tick=\?/);
        assert.deepStrictEqual(db.doQuery.firstCall.args[1], ['BTC', 'BTC']);
    });

    it('keeps the pending-obligation database contract as numeric action indexes', async function () {
        const db = { doQuery: sinon.stub().resolves([{ action_index: '35' }, { action_index: 50 }]) };
        const rows = await coinpayMethods.getPendingCoinpayObligationsByOrder.call(db, 30);
        assert.deepStrictEqual(rows, [35, 50]);
        assert.deepStrictEqual(db.doQuery.firstCall.args[1], [30, 30]);
    });

    it('reads both mirror sides and excludes a locally settled match', async function () {
        const mirror = { doQueryStrict: sinon.stub().resolves([
            { match_id: 'a', a_chain: 'BTC', a_action_index: 20, a_ownership: 1,
                b_chain: 'LTC', b_action_index: 200, b_ownership: 0 },
            { match_id: 'b', a_chain: 'LTC', a_action_index: 300, a_ownership: 0,
                b_chain: 'BTC', b_action_index: 30, b_ownership: 1 },
            { match_id: 'done', a_chain: 'BTC', a_action_index: 40, a_ownership: 1,
                b_chain: 'LTC', b_action_index: 400, b_ownership: 0 }
        ]) };
        const db = {
            config: { NETWORK: 'mainnet', COIN: 'BTC' },
            mirrorBindClause: sinon.stub().returns({ sql: 'effective_time <= ?', args: [1000] }),
            mirrorDb: sinon.stub().returns(mirror),
            doQuery: sinon.stub().resolves([{ match_id: 'done' }])
        };
        const rows = await auditMethods.getPendingOwnershipCrossChainCommitments.call(db, 1000, 500);
        assert.deepStrictEqual(rows, [
            { offer_action_index: 20, commitment_index: 'a', commitment_type: 'cross_chain' },
            { offer_action_index: 30, commitment_index: 'b', commitment_type: 'cross_chain' }
        ]);
        assert.deepStrictEqual(mirror.doQueryStrict.firstCall.args[1],
            ['mainnet', 1000, 'BTC', 'BTC']);
        assert.match(mirror.doQueryStrict.firstCall.args[0], /status='finalized'/);
    });
});
