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
 * XChain Indexer - Database mixin: broadcasts
 * 
 * The queries over the broadcasts table family in src/sql/. Installed onto Database.prototype by
 * db/index.js, so call sites stay this.db.<method>().
 *
 ********************************************************************/

const { fitRefusedText } = require('../column_text.js');

// broadcasts.broadcast_action_index is BIGINT UNSIGNED; a refused row fits the wire value to
// it (see fitRefusedIntegerFields). No reader brings the column into a verdict or a hash.
const BROADCAST_INTEGER_FIELDS = Object.freeze(['BROADCAST_ACTION_INDEX']);

module.exports = {

    // Create/Update record in `broadcasts` table
    async createBroadcast(data){
        data                       = this.fitRefusedIntegerFields(this.normalizeDataValues(data), BROADCAST_INTEGER_FIELDS);
        let memo_id                = await this.createMemo(data['MEMO']);
        let status_id              = await this.createStatus(data['STATUS']);
        let action_index           = data['ACTION_INDEX'];
        let broadcast_action_index = data['BROADCAST_ACTION_INDEX'];
        let message                = fitRefusedText(data['STATUS'], data['MESSAGE'], 250);
        let value                  = fitRefusedText(data['STATUS'], data['VALUE'], 25);
        let fee                    = data['FEE'];
        // Check if record already exists for this broadcast
        let query  = `SELECT
                            action_index
                        FROM
                            broadcasts
                        WHERE
                            action_index=?`;
        let args = [action_index];
        let exists = false;
        let results = await this.doQuery(query, args);
        if(results.length > 0)
            exists = true;
        if(exists){
            // UPDATE record
            query = `UPDATE
                        broadcasts
                    SET
                        message=?,
                        value=?,
                        fee=?,
                        broadcast_action_index=?,
                        memo_id=?,
                        status_id=?
                    WHERE 
                        action_index=?`;
        } else {
            // INSERT record
            query = `INSERT INTO broadcasts (message, value, fee, broadcast_action_index, memo_id, status_id, action_index) values (?, ?, ?, ?, ?, ?, ?)`;
        }
        args    = [message, value, fee, broadcast_action_index, memo_id, status_id, action_index];
        results = await this.doQuery(query, args);
    },

};
