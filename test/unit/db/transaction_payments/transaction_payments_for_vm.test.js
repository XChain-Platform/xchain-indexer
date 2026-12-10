// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const deposits = require('../../../../src/db/deposits/index.js');
const gateRegistry = require('../../../../src/consensus/gate_registry.js');

const ACTIVATION = 'transaction_payment_activation.TRANSACTION_PAYMENT_ACTIVATION';

describe('VM transaction payment attribution', function () {
    it('arms Mainnet at the 1.0.2 heights while testnet arms per chain and regtest is active', function () {
        const row = gateRegistry.get(ACTIVATION);
        assert.strictEqual(row.mainnet, 981500);
        assert.strictEqual(row.regtest, 0);
        assert.strictEqual(gateRegistry.activeAt(ACTIVATION, 'mainnet', 'BTC', 100, null), false);
        assert.strictEqual(gateRegistry.activeAt(ACTIVATION, 'mainnet', 'BTC', 981500, null), true);
        assert.strictEqual(gateRegistry.activeAt(ACTIVATION, 'testnet', 'BTC', row['BTC:testnet'] - 1, null), false);
        assert.strictEqual(gateRegistry.activeAt(ACTIVATION, 'testnet', 'BTC', row['BTC:testnet'], null), true);
        assert.strictEqual(gateRegistry.activeAt(ACTIVATION, 'regtest', 'BTC', 0, null), true);
    });

    it('selects only earlier valid deposits in the execution transaction from its true source', async function () {
        let captured;
        const db = {
            doQuery: async (sql, args) => {
                captured = { sql, args };
                return [{ tick: 'TEST', amount: '10' }];
            }
        };

        const rows = await deposits.getTransactionPaymentsForVM.call(db, 5, 42);

        assert.deepStrictEqual(rows, [{ tick: 'TEST', amount: '10' }]);
        assert.deepStrictEqual(captured.args, [42, 5]);
        assert.match(captured.sql, /deposit_action\.tx_index = execution_action\.tx_index/);
        assert.match(captured.sql, /deposit_action\.source_id = execution_action\.source_id/);
        assert.match(captured.sql, /deposit_action\.action_index < execution_action\.action_index/);
        assert.match(captured.sql, /deposit_action\.action_index > COALESCE/);
        assert.match(captured.sql, /INNER JOIN contract_executions e/);
        assert.match(captured.sql, /INNER JOIN index_actions prev_kind/);
        assert.match(captured.sql, /prev_kind\.id = prev\.action_id/);
        assert.match(captured.sql, /prev_kind\.action = 'EXECUTE'/);
        assert.match(captured.sql, /deposit_status\.status = 'valid'/);
    });
});
