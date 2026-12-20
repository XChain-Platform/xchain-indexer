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
 **********************************************************************
 *
 * XChain Indexer - anchored archive root mirror admission
 *
 ********************************************************************/

'use strict';

module.exports = {
    async anchoredRootRowAllowed(table, row){
        if(table === 'anchor_root_batches') return String(row && row.status) === 'anchored';
        if(table !== 'anchor_root_rows') return true;
        if(!row || typeof row.network !== 'string' ||
           typeof row.row_root !== 'string') return false;
        let batches = await this.hubDb.doQuery(
            "SELECT row_root FROM anchor_root_batches WHERE network = ? AND row_root = ? AND status = 'anchored' LIMIT 1",
            [row.network, row.row_root]);
        return Array.isArray(batches) && batches.length === 1;
    },

    async noteAnchoredRootBatch(table, row){
        if(table !== 'anchor_root_batches' || String(row && row.status) !== 'anchored') return;
        // Rows may have arrived while the batch was proposed or signed. Re-page them
        // after the anchored batch is durable so those earlier refusals are retried.
        this.markRepageOwed(['anchor_root_rows']);
        if(this.running && !this._bootstrapping) await this.bootstrapTable('anchor_root_rows');
    }
};
