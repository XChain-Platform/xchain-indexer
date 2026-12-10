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

'use strict';

const stats = require('../stats/engine.js');

function statsContext(db, extra){
    const ctx = Object.assign({
        coin: db.config['COIN'],
        network: db.config['NETWORK']
    }, extra || {});
    if(db.constructor.statsFamiliesOverride) ctx.families = db.constructor.statsFamiliesOverride;
    if(db.util && typeof db.util.logError === 'function') ctx.log = message => db.util.logError(message);
    return ctx;
}

module.exports = {
    async refreshStatsForBlock(block){
        return stats.refreshForBlock(this, block, statsContext(this, { asOfBlock: block }));
    },

    async collectStatsRange(from, to){
        return stats.collectRange(this, from, to, statsContext(this, { asOfBlock: to }));
    },

    async applyStatsRollback(collected, toBlock){
        return stats.applyRollback(this, collected, toBlock, statsContext(this, { asOfBlock: toBlock }));
    },

    async refreshStatsFamily(name, keys, asOfBlock){
        return stats.refreshFamily(this, name, keys, statsContext(this, { asOfBlock }));
    },

    async restartStatsFamily(name){
        return stats.restartFamily(this, name, statsContext(this));
    },

    async restartStatsAll(){
        return stats.restartAll(this, statsContext(this));
    },

    async statsReadiness(){
        return stats.readiness(this, statsContext(this));
    }
};
