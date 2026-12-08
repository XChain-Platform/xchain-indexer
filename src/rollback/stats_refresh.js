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
 * XChain Indexer - Rollback: stats refresh
 *
 ********************************************************************/

'use strict';

module.exports = {

    async collectStatsScope(block_index){
        if(typeof this.indexerDb.collectStatsRange !== 'function') return {};
        let lastIndexedBlock = await this.indexerDb.getLatestBlockIndex();
        return this.indexerDb.collectStatsRange(block_index, lastIndexedBlock);
    },

    async applyStatsAfterRollback(collected, block_index){
        if(typeof this.indexerDb.applyStatsRollback !== 'function') return;
        let prior = this.indexerDb.suppressIndexIdCreation;
        this.indexerDb.suppressIndexIdCreation = true;
        try {
            await this.indexerDb.applyStatsRollback(collected, block_index);
        } finally {
            this.indexerDb.suppressIndexIdCreation = prior;
        }
    },

};
