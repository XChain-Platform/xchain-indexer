/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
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
 * Read the expiry-cap activation and bind the triggering block time to
 * market candidate queries so expired items cannot be matched or edited.
 *
 ********************************************************************/

'use strict';

const gateRegistry = require('../consensus/gate_registry');
const GATE = 'order_expiry_cap_activation.ORDER_EXPIRY_CAP_ACTIVATION';

function active(config, data){
    if(data['BLOCK_INDEX'] == null)
        return false;
    return gateRegistry.activeAt(GATE, config['NETWORK'], config['COIN'], Number(data['BLOCK_INDEX']), null);
}

// Match getExpiredItems: latest valid non-null edit, then base, then zero.
function effectiveExpirationSql(type, alias){
    return `COALESCE((
        SELECT e1.expiration
        FROM ${type}_edits e1
        INNER JOIN index_statuses e2 ON (e2.id=e1.status_id)
        WHERE e1.${type}_action_index=${alias}.action_index
            AND e2.status='valid' AND e1.expiration IS NOT NULL
        ORDER BY e1.action_index DESC LIMIT 1
    ), ${alias}.expiration, 0)`;
}

async function isExpired(db, type, actionIndex, blockTime){
    const rows = await db.doQuery(`SELECT m.action_index FROM ${type}s m
        WHERE m.action_index=? AND ${effectiveExpirationSql(type, 'm')} < ?`,
    [actionIndex, blockTime]);
    return rows.length > 0;
}

module.exports = { active, effectiveExpirationSql, isExpired };
