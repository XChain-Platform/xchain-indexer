/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 *
 * XChain Indexer - Database mixin: deposits
 * 
 * The queries over the deposits table family in src/sql/. Installed onto Database.prototype by
 * db/index.js, so call sites stay this.db.<method>().
 *
 ********************************************************************/

const { leafTickId } = require('../leaf_tick.js');

module.exports = {

    // Create record in `deposits` table
    async createDeposit(data){
        // A refused row's prefixed CONTRACT_ACTION_INDEX stores NULL (see nullRefusedPrefixedFields)
        data             = this.nullRefusedPrefixedFields(this.normalizeDataValues(data), ['CONTRACT_ACTION_INDEX']);
        let status_id    = await this.createStatus(data['STATUS']);
        let source_id    = await this.getAddressId(data['SOURCE']);
        let tick_id      = await leafTickId(this, await this.createTicker(data['TICK']), data);
        let action_index = data['ACTION_INDEX'];
        let contract_index = data['CONTRACT_ACTION_INDEX'];
        let amount       = data['AMOUNT'];
        let block_index  = data['BLOCK_INDEX'];
        let query  = "SELECT action_index FROM deposits WHERE action_index=? LIMIT 1";
        let args   = [action_index];
        let exists = false;
        let results = await this.doQuery(query, args);
        if(results.length > 0)
            exists = true;
        if(exists){
            query = `UPDATE deposits SET
                        contract_index=?, source_id=?, tick_id=?, amount=?, status_id=?, block_index=?
                    WHERE action_index=?`;
            args = [contract_index, source_id, tick_id, amount, status_id, block_index, action_index];
        } else {
            query = `INSERT INTO deposits
                        (contract_index, source_id, tick_id, amount, status_id, block_index, action_index)
                    VALUES (?, ?, ?, ?, ?, ?, ?)`;
            args = [contract_index, source_id, tick_id, amount, status_id, block_index, action_index];
        }
        await this.doQuery(query, args);
    },

    // Valid deposits made since the caller's previous EXECUTE of this contract in
    // the transaction, before this execution and scoped to the target contract.
    async getTransactionPaymentsForVM(contractIndex, executionActionIndex){
        let query = `SELECT tick.tick AS tick, deposit.amount
                     FROM actions execution_action
                     INNER JOIN actions deposit_action
                        ON deposit_action.tx_index = execution_action.tx_index
                     INNER JOIN deposits deposit
                        ON deposit.action_index = deposit_action.action_index
                     INNER JOIN index_statuses deposit_status
                        ON deposit_status.id = deposit.status_id
                     INNER JOIN index_tickers tick
                        ON tick.id = deposit.tick_id
                     WHERE execution_action.action_index = ?
                       AND deposit.contract_index = ?
                       AND deposit_action.source_id = execution_action.source_id
                       AND deposit_action.action_index < execution_action.action_index
                       AND deposit_action.action_index > COALESCE((
                           SELECT MAX(prev.action_index)
                           FROM actions prev
                           INNER JOIN contract_executions e
                              ON e.action_index = prev.action_index
                           INNER JOIN index_actions prev_kind
                              ON prev_kind.id = prev.action_id
                             AND prev_kind.action = 'EXECUTE'
                           WHERE prev.tx_index = execution_action.tx_index
                             AND prev.source_id = execution_action.source_id
                             AND e.contract_index = deposit.contract_index
                             AND prev.action_index < execution_action.action_index
                       ), 0)
                       AND deposit_status.status = 'valid'
                     ORDER BY deposit_action.action_index ASC`;
        return this.doQuery(query, [executionActionIndex, contractIndex]);
    },

};
