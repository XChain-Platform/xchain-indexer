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

const { getLogger } = require('../../observability/index.js');
const { OPTIONAL_MIRROR_TABLES } = require('./mirror_tables.js');

// How many anchored batch keys one process remembers. A leaf names its batch, and every
// leaf of a batch arrives together, so a small window turns one read per leaf into one
// read per batch. Oldest forgotten first.
const ANCHORED_ROOT_MEMO_CAP = 4096;

function rememberAnchoredRoot(sync, key){
    if(!(sync._anchoredRootKeys instanceof Set)) sync._anchoredRootKeys = new Set();
    sync._anchoredRootKeys.add(key);
    while(sync._anchoredRootKeys.size > ANCHORED_ROOT_MEMO_CAP)
        sync._anchoredRootKeys.delete(sync._anchoredRootKeys.values().next().value);
}

module.exports = {
    // Take the optional tables this connection's hub serves from its ready frame. A frame
    // without optional_tables (a hub built before them) offers none.
    noteOptionalTablesOffered(event){
        let listed = (event && Array.isArray(event.optional_tables)) ? event.optional_tables : [];
        this._optionalTablesOffered = new Set(OPTIONAL_MIRROR_TABLES.filter(t => listed.includes(t)));
    },

    // A table this connection drains and certifies: every required table, and an optional
    // one only while the hub offers it.
    mirrorTableActive(table){
        if(!OPTIONAL_MIRROR_TABLES.includes(table)) return true;
        return this._optionalTablesOffered instanceof Set && this._optionalTablesOffered.has(table);
    },

    // A 404 from an optional table's snapshot page means this hub does not serve it after
    // all. Both root tables leave the drain together, because a leaf is admitted only under
    // its batch, until a later ready frame offers them again. True when the error was that.
    withdrawOptionalTable(table, err){
        if(!OPTIONAL_MIRROR_TABLES.includes(table) || Number(err && err.statusCode) !== 404) return false;
        this._optionalTablesOffered = new Set();
        getLogger().warn('HubDbSync: the hub answered 404 for ' + table + '; draining no optional table ' +
            '(' + OPTIONAL_MIRROR_TABLES.join(', ') + ') until it offers them again');
        return true;
    },

    // Mirror admission for the anchored row store: a batch only when anchored, and a leaf
    // only once its anchored batch is held locally. An anchored batch never loses that
    // status, so a remembered key needs no re-read.
    async anchoredRootRowAllowed(table, row){
        if(table === 'anchor_root_batches') return String(row && row.status) === 'anchored';
        if(table !== 'anchor_root_rows') return true;
        if(!row || typeof row.network !== 'string' ||
           typeof row.row_root !== 'string') return false;
        let key = row.network + '|' + row.row_root;
        if(this._anchoredRootKeys instanceof Set && this._anchoredRootKeys.has(key)) return true;
        let batches = await this.hubDb.doQuery(
            "SELECT row_root FROM anchor_root_batches WHERE network = ? AND row_root = ? AND status = 'anchored' LIMIT 1",
            [row.network, row.row_root]);
        let held = Array.isArray(batches) && batches.length === 1;
        if(held) rememberAnchoredRoot(this, key);
        return held;
    }
};
