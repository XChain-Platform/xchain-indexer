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

const merkle = require('../../consensus/merkle.js');
const { rowKey } = require('../../consensus/archive_row/row_key.js');
const { getLogger } = require('../../observability/index.js');
const { OPTIONAL_MIRROR_TABLES } = require('./mirror_tables.js');

// How many held batches keep their derived leaf hashes in memory. Every leaf of a batch
// arrives together, so a small window turns one body read per leaf into one per batch,
// and a batch holds up to 10000 leaves, so the window stays small. Oldest forgotten first.
const ANCHORED_ROOT_LEAF_MEMO_CAP = 8;
// How many refused batch keys are remembered so a refusal is logged once, not per leaf.
const ANCHORED_ROOT_REFUSAL_LOG_CAP = 4096;

function rememberBatchLeaves(sync, key, leaves){
    if(!(sync._anchoredRootLeaves instanceof Map)) sync._anchoredRootLeaves = new Map();
    sync._anchoredRootLeaves.set(key, leaves);
    while(sync._anchoredRootLeaves.size > ANCHORED_ROOT_LEAF_MEMO_CAP)
        sync._anchoredRootLeaves.delete(sync._anchoredRootLeaves.keys().next().value);
}

function logRefusedRoot(sync, key, reason){
    if(!(sync._anchoredRootRefusals instanceof Set)) sync._anchoredRootRefusals = new Set();
    if(sync._anchoredRootRefusals.has(key)) return;
    sync._anchoredRootRefusals.add(key);
    while(sync._anchoredRootRefusals.size > ANCHORED_ROOT_REFUSAL_LOG_CAP)
        sync._anchoredRootRefusals.delete(sync._anchoredRootRefusals.values().next().value);
    getLogger().warn('HubDbSync: refusing anchored root batch ' + key.slice(0, 96) + ': ' + reason);
}

// The hex leaf hashes of a batch whose body reproduces its row_root and the counts and
// network signed beside it, the derivation the hub row store applies before it stores a
// batch. Null for any batch that does not, malformed input included.
function verifiedBatchLeaves(batch){
    try {
        let body = JSON.parse(String(batch.body_json));
        if(!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.matches)) return null;
        let leaves = merkle.archiveRowLeaves(body);
        if(leaves.length < 1 || leaves.length !== Number(batch.row_count)) return null;
        if(body.matches.length !== Number(batch.match_count) || String(body.network) !== String(batch.network)) return null;
        if(merkle.toHex(merkle.fixedMerkleRoot(leaves)) !== String(batch.row_root)) return null;
        return leaves.map(leaf => merkle.toHex(leaf));
    } catch(_error){
        return null;
    }
}

// A leaf belongs to a verified batch only when its own hash re-derives from kind and
// row_json and equals the body's leaf at its index. No hash covers row_key, so it must
// also be the key the row store derives from that verified row, or a hub could file a
// proven row under another row's key in the mirror's key index.
function leafInBatch(row, leaves){
    if(typeof row.leaf_index !== 'number' && !/^\d+$/.test(String(row.leaf_index))) return false;
    let index = Number(row.leaf_index);
    if(!Number.isSafeInteger(index) || index < 0 || index >= leaves.length) return false;
    try {
        let derived = merkle.toHex(merkle.leafHash(merkle.joinFields(['XCAROW', '1', String(row.kind), String(row.row_json)])));
        if(derived !== String(row.leaf_hash) || derived !== leaves[index]) return false;
        return typeof row.row_key === 'string' && row.row_key === rowKey(String(row.kind), JSON.parse(String(row.row_json)));
    } catch(_error){
        return false;
    }
}

// The leaves of the anchored batch this mirror holds under key: memo first, else one read
// of the held body. Null when no anchored batch is held; empty when the held body does not
// reproduce its root, which refuses every leaf under it.
async function heldBatchLeaves(sync, row, key){
    let memo = sync._anchoredRootLeaves instanceof Map ? sync._anchoredRootLeaves.get(key) : undefined;
    if(memo) return memo;
    let batches = await sync.hubDb.doQuery(
        'SELECT network, row_root, row_count, match_count, body_json FROM anchor_root_batches ' +
        "WHERE network = ? AND row_root = ? AND status = 'anchored' LIMIT 1",
        [row.network, row.row_root]);
    if(!Array.isArray(batches) || batches.length !== 1) return null;
    let leaves = verifiedBatchLeaves(batches[0]);
    if(!leaves){
        logRefusedRoot(sync, key, 'the held body does not reproduce its row_root; its leaves are refused');
        leaves = [];
    }
    rememberBatchLeaves(sync, key, leaves);
    return leaves;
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

    // Mirror admission for the anchored row store: a batch only when anchored and its body
    // reproduces its row_root, and a leaf only once its anchored batch is held locally and
    // the leaf re-derives to the body's leaf at its index. An anchored batch is immutable
    // under its key, so remembered leaves need no re-read.
    async anchoredRootRowAllowed(table, row){
        if(table === 'anchor_root_batches'){
            if(String(row && row.status) !== 'anchored') return false;
            if(verifiedBatchLeaves(row)) return true;
            logRefusedRoot(this, String(row.network) + '|' + String(row.row_root),
                'its body does not reproduce its row_root, row_count, match_count or network');
            return false;
        }
        if(table !== 'anchor_root_rows') return true;
        if(!row || typeof row.network !== 'string' ||
           typeof row.row_root !== 'string') return false;
        let key = row.network + '|' + row.row_root;
        let leaves = await heldBatchLeaves(this, row, key);
        if(!leaves) return false;
        if(leafInBatch(row, leaves)) return true;
        if(leaves.length) logRefusedRoot(this, key, 'a served leaf is not the body leaf at its index under its derived row_key');
        return false;
    }
};
