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
 * XChain Indexer - fixed-window rate-limit store with multi-hit charges.
 *
 ********************************************************************/

'use strict';

class FixedWindowStore {
    constructor(){
        this.windowMs = 60 * 1000;
        this.windows = new Map();
        this.nextSweepAt = 0;
        this.localKeys = true;
    }

    init(options){
        if(options && Number.isFinite(options.windowMs) && options.windowMs > 0)
            this.windowMs = options.windowMs;
    }

    currentWindow(key, now){
        const entry = this.windows.get(key);
        if(!entry) return null;
        if(entry.resetAt <= now){
            this.windows.delete(key);
            return null;
        }
        return entry;
    }

    sweep(now){
        if(now < this.nextSweepAt) return;
        for(const [key, entry] of this.windows)
            if(entry.resetAt <= now) this.windows.delete(key);
        this.nextSweepAt = now + this.windowMs;
    }

    incrementBy(key, hits){
        const now = Date.now();
        this.sweep(now);
        let entry = this.currentWindow(key, now);
        if(!entry){
            entry = { hits: 0, resetAt: now + this.windowMs };
            this.windows.set(key, entry);
        }
        entry.hits += Math.max(0, Math.floor(hits));
        return { totalHits: entry.hits, resetTime: new Date(entry.resetAt) };
    }

    async increment(key){ return this.incrementBy(key, 1); }
    async get(key){
        const entry = this.currentWindow(key, Date.now());
        return entry ? { totalHits: entry.hits, resetTime: new Date(entry.resetAt) } : undefined;
    }
    async decrement(key){
        const entry = this.currentWindow(key, Date.now());
        if(entry && entry.hits > 0) entry.hits -= 1;
    }
    async resetKey(key){ this.windows.delete(key); }
    async resetAll(){ this.windows.clear(); }
}

module.exports = FixedWindowStore;
