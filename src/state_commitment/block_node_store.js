/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 **********************************************************************
 * Block-scoped read prefetch and write buffer for state-tree nodes.
 ********************************************************************/

'use strict';

const M = require('../consensus/merkle.js');
const NODE_ROWS = require('../db/subtree/node_store_rows.js');

const BLOCK_NODE_PUT_CHUNK = 500;
const BLOCK_NODE_READ_GROUP = 500;
const BLOCK_NODE_HELD_MAX = 262144;
const EMPTY_CONSTANTS = new Set(M.EMPTY.map(M.toHex));

class BlockNodeStore {
    constructor(store, opts){
        this.store = store;
        this.held = new Map();
        this.prefetched = new Map();
        this.prefetchActive = false;
        this.heldMax = opts && opts.heldMax != null ? opts.heldMax : BLOCK_NODE_HELD_MAX;
        this.flushCount = 0;
    }

    localRow(hash){
        if(EMPTY_CONSTANTS.has(hash)) return null;
        return this.held.get(hash) || this.prefetched.get(hash);
    }

    async get(hash){
        if(EMPTY_CONSTANTS.has(hash)) return null;
        const row = this.localRow(hash);
        return row === undefined ? this.store.get(hash) : row;
    }

    async getMany(hashes){
        const found = new Map();
        const misses = [];
        for(const hash of hashes){
            if(EMPTY_CONSTANTS.has(hash)) continue;
            const row = this.localRow(hash);
            if(row === undefined) misses.push(hash);
            else found.set(hash, row);
        }
        if(!misses.length) return found;
        if(typeof this.store.getMany === 'function'){
            for(const [hash, row] of await this.store.getMany(misses)) found.set(hash, row);
        } else {
            for(const hash of misses){
                const row = await this.store.get(hash);
                if(row) found.set(hash, row);
            }
        }
        return found;
    }

    async prefetchPaths(root, keyBufs){
        this.prefetched.clear();
        this.prefetchActive = true;
        const paths = keyBufs.map(key => ({ key, hash: root, empty: false }));
        for(let depth = 0; depth < M.SMT_DEPTH; depth++){
            const wanted = [];
            const seen = new Set();
            for(const path of paths){
                if(path.empty || EMPTY_CONSTANTS.has(path.hash)){
                    path.empty = true;
                } else if(this.held.has(path.hash)){
                    this.prefetched.set(path.hash, this.held.get(path.hash));
                } else if(!this.prefetched.has(path.hash) && !seen.has(path.hash)){
                    seen.add(path.hash);
                    wanted.push(path.hash);
                }
            }
            for(const [hash, row] of await this.getMany(wanted)) this.prefetched.set(hash, row);
            for(const path of paths){
                if(path.empty) continue;
                const row = this.localRow(path.hash);
                if(!row){ path.empty = true; continue; }
                path.hash = M.bitAt(path.key, depth) === 0 ? row.left_hash : row.right_hash;
            }
        }
    }

    clearPrefetched(){
        this.prefetched.clear();
        this.prefetchActive = false;
    }

    async put(hash, left, right){
        const row = { left_hash: left, right_hash: right };
        if(!this.held.has(hash)) this.held.set(hash, row);
        if(this.prefetchActive && !this.prefetched.has(hash)) this.prefetched.set(hash, row);
        if(this.held.size >= this.heldMax) await this.flush();
    }

    async putMany(nodes){
        for(const node of nodes){
            const row = { left_hash: node.left, right_hash: node.right };
            if(!this.held.has(node.hash)) this.held.set(node.hash, row);
            if(this.prefetchActive && !this.prefetched.has(node.hash)) this.prefetched.set(node.hash, row);
            if(this.held.size >= this.heldMax) await this.flush();
        }
    }

    async flush(){
        if(!this.held.size) return;
        const nodes = [];
        for(const [hash, row] of this.held)
            nodes.push({ hash, left: row.left_hash, right: row.right_hash });
        nodes.sort((a, b) => a.hash < b.hash ? -1 : (a.hash > b.hash ? 1 : 0));
        if(this.store.db && typeof this.store.db.doQueryStrict === 'function'){
            for(let i = 0; i < nodes.length; i += BLOCK_NODE_PUT_CHUNK)
                await NODE_ROWS.insertNodeRows(this.store.db, nodes.slice(i, i + BLOCK_NODE_PUT_CHUNK));
        } else if(typeof this.store.putMany === 'function'){
            await this.store.putMany(nodes);
        } else {
            for(const node of nodes) await this.store.put(node.hash, node.left, node.right);
        }
        this.held.clear();
        this.flushCount++;
    }
}

async function applySmtUpdates(smt, root, updates){
    for(let offset = 0; offset < updates.length; offset += BLOCK_NODE_READ_GROUP){
        const group = updates.slice(offset, offset + BLOCK_NODE_READ_GROUP);
        if(typeof smt.store.prefetchPaths === 'function')
            await smt.store.prefetchPaths(root, group.map(change => change.key));
        try {
            for(const change of group) root = await smt.update(root, change.key, change.leaf);
        } finally {
            if(typeof smt.store.clearPrefetched === 'function') smt.store.clearPrefetched();
        }
    }
    return root;
}

module.exports = {
    BLOCK_NODE_HELD_MAX,
    BLOCK_NODE_PUT_CHUNK,
    BLOCK_NODE_READ_GROUP,
    BlockNodeStore,
    applySmtUpdates
};
