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

const fs = require('fs');
const path = require('path');
const { readCounts, setCounts } = require('./store.js');
const { SHARED_BUCKET_OWNERS, clearStatsScopes, clearSharedBuckets } = require('./rows.js');

let discovered = null;

function loadFamilies(){
    if(discovered) return discovered;
    const directory = path.join(__dirname, 'families');
    if(!fs.existsSync(directory)) return [];
    discovered = fs.readdirSync(directory).filter(file => file.endsWith('.js')).sort().map(file => {
        const family = require(path.join(directory, file));
        return Object.assign({ name: path.basename(file, '.js') }, family);
    });
    return discovered;
}

function familiesFor(ctx){
    const override = ctx && ctx.families;
    if(!override) return loadFamilies();
    const list = Array.isArray(override) ? override : Object.keys(override).map(name =>
        Object.assign({ name }, override[name]));
    return list.map((family, index) => Object.assign({ name: family.name || String(index) }, family))
        .sort((a, b) => a.name.localeCompare(b.name));
}

function fixedValue(row, fallback){
    if(!row) return fallback;
    const value = String(row.value);
    return value.replace(/\.0+$/, '');
}

async function readState(db, families, includeApplied){
    const buckets = [];
    for(const family of families) buckets.push(family.name + '.cursor', family.name + '.ready');
    if(includeApplied) buckets.push('applied_block');
    const values = await readCounts(db, 'meta', buckets);
    const state = {};
    for(const family of families) state[family.name] = {
        cursor: fixedValue(values.get(family.name + '.cursor'), '0'),
        ready: fixedValue(values.get(family.name + '.ready'), '0') === '1'
    };
    if(includeApplied) state.appliedBlock = fixedValue(values.get('applied_block'), '0');
    return state;
}

async function writeMeta(db, values, block){
    const rows = Object.keys(values).sort().map(bucket => ({
        bucket, value: String(values[bucket]), lastIndex: String(block || 0)
    }));
    await setCounts(db, 'meta', rows, block || 0);
}

function outputScopes(family){
    return family.scopes || family.clearScopes || (family.clear && family.clear.scopes) || [];
}

function outputTables(family){
    return family.statsTables || family.outputTables || family.clearTables ||
        (family.clear && family.clear.tables) || [];
}

// Clears what these families wrote and rewinds them. Other families keep their buckets in a
// shared scope, because nothing would recount them.
async function resetSet(db, families, wholeScopes){
    const scopes = Array.from(new Set(families.flatMap(outputScopes))).sort();
    const tables = Array.from(new Set(families.flatMap(outputTables))).sort();
    const cleared = wholeScopes ? scopes : scopes.filter(scope => !SHARED_BUCKET_OWNERS[scope]);
    await clearStatsScopes(db, cleared, tables);
    if(!wholeScopes) await clearSharedBuckets(db, families.map(family => family.name));
    const meta = {};
    for(const family of families){
        meta[family.name + '.cursor'] = '0';
        meta[family.name + '.ready'] = '0';
    }
    await writeMeta(db, meta, 0);
}

function retryFatal(error){
    return Boolean(error && (error.fatal || Number(error.errno) === 1213 || Number(error.errno) === 1205));
}

async function guarded(db, family, block, ctx, task){
    try {
        return { ok: true, value: await task() };
    } catch(error){
        if(retryFatal(error)) throw error;
        if(ctx && typeof ctx.log === 'function')
            ctx.log(('stats family ' + family.name + ' failed at block ' + block + ': ' + error.message)
                .replace(/\s+/g, ' '));
        await resetSet(db, [family]);
        return { ok: false };
    }
}

function familyContext(ctx, fields){
    return Object.assign({}, ctx || {}, fields);
}

async function collectApply(db, family, from, to, ctx, state, direction){
    const local = familyContext(ctx, {
        asOfBlock: to,
        direction,
        cursor: family.mode === 'delta' && state && !state.ready ? state.cursor : null
    });
    const keys = await family.collect(db, from, to, local);
    await family.apply(db, keys, local);
    return keys;
}

function envLimit(raw, fallback){
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

async function applyBackfillBatch(db, family, batch, cursor, block, ctx){
    if(batch && batch.keys !== undefined)
        await family.apply(db, batch.keys, familyContext(ctx, {
            asOfBlock: block, direction: 1, cursor, backfill: true
        }));
    else if(batch && batch.collected !== undefined)
        await family.apply(db, batch.collected, familyContext(ctx, {
            asOfBlock: block, direction: 1, cursor, backfill: true
        }));
}

async function backfillFamily(db, family, state, block, ctx, started, budget, batchLimit){
    if(state.ready) return;
    if(typeof family.backfillBatch !== 'function'){
        state.ready = true;
        await writeMeta(db, { [family.name + '.ready']: '1' }, block);
        return;
    }
    let turns = 0;
    do {
        const batch = await family.backfillBatch(db, state.cursor, batchLimit,
            familyContext(ctx, { asOfBlock: block, direction: 1, cursor: state.cursor, backfill: true }));
        await applyBackfillBatch(db, family, batch, state.cursor, block, ctx);
        if(batch && batch.nextCursor != null) state.cursor = String(batch.nextCursor);
        else if(batch && batch.cursor != null) state.cursor = String(batch.cursor);
        state.ready = !batch || batch.done === true;
        await writeMeta(db, {
            [family.name + '.cursor']: state.cursor,
            [family.name + '.ready']: state.ready ? '1' : '0'
        }, block);
        turns += 1;
    } while(!state.ready && turns < 10000 && (budget === 0 || Date.now() - started < budget));
}

async function runBackfills(db, families, state, block, ctx, skipped){
    const started = Date.now();
    const budget = envLimit(process.env.XCHAIN_STATS_BACKFILL_MS, 250);
    const batchLimit = envLimit(process.env.XCHAIN_STATS_BACKFILL_BATCH, 2000) || 2000;
    for(const family of families){
        if(skipped.has(family.name)) continue;
        if(Date.now() - started >= budget && budget !== 0) break;
        const result = await guarded(db, family, block, ctx, () =>
            backfillFamily(db, family, state[family.name], block, ctx, started, budget, batchLimit));
        if(!result.ok) state[family.name] = { cursor: '0', ready: false };
    }
}

async function refreshForBlock(db, block, ctx){
    const families = familiesFor(ctx);
    const state = await readState(db, families, false);
    const skipped = new Set();
    for(const family of families){
        const result = await guarded(db, family, block, ctx, () =>
            collectApply(db, family, block, block, ctx, state[family.name], 1));
        if(!result.ok){
            state[family.name] = { cursor: '0', ready: false };
            skipped.add(family.name);
        }
    }
    await runBackfills(db, families, state, block, ctx, skipped);
    await writeMeta(db, { applied_block: block }, block);
}

async function collectRange(db, from, to, ctx){
    const families = familiesFor(ctx);
    const state = await readState(db, families, false);
    const collected = {};
    for(const family of families){
        const local = familyContext(ctx, {
            asOfBlock: to, direction: -1,
            cursor: family.mode === 'delta' && !state[family.name].ready ? state[family.name].cursor : null
        });
        const result = await guarded(db, family, to, ctx, () => family.collect(db, from, to, local));
        if(result.ok) collected[family.name] = result.value;
    }
    return collected;
}

async function applyRollback(db, collected, toBlock, ctx){
    const families = familiesFor(ctx);
    for(const family of families){
        if(!Object.prototype.hasOwnProperty.call(collected || {}, family.name)) continue;
        const direction = family.mode === 'delta' ? -1 : 1;
        await guarded(db, family, toBlock, ctx, () => family.apply(db, collected[family.name],
            familyContext(ctx, { asOfBlock: toBlock, direction })));
    }
    await writeMeta(db, { applied_block: toBlock }, toBlock);
}

function laterBlock(from, applied){
    const first = BigInt(String(from));
    const next = BigInt(String(applied)) + 1n;
    return (first > next ? first : next).toString();
}

async function refreshRange(db, from, to, ctx){
    const families = familiesFor(ctx);
    const state = await readState(db, families, true);
    for(const family of families){
        const start = family.mode === 'delta' ? laterBlock(from, state.appliedBlock) : from;
        if(BigInt(String(start)) > BigInt(String(to))) continue;
        await guarded(db, family, to, ctx, () =>
            collectApply(db, family, start, to, ctx, state[family.name], 1));
    }
    await writeMeta(db, { applied_block: to }, to);
}

function findFamily(name, ctx){
    const family = familiesFor(ctx).find(item => item.name === name);
    if(!family) throw new Error('Unknown stats family: ' + name);
    return family;
}

async function refreshFamily(db, name, keys, ctx){
    const family = findFamily(name, ctx);
    const block = ctx && ctx.asOfBlock != null ? ctx.asOfBlock : 0;
    const result = await guarded(db, family, block, ctx, () => family.apply(db, keys,
        familyContext(ctx, { direction: 1, asOfBlock: block })));
    return result.value;
}

function dumpEntries(tables){
    if(Array.isArray(tables)) return tables.map(item => [item.table || item.name, item.rows || item.data || []]);
    return Object.keys(tables || {}).map(table => [table, tables[table]]);
}

function mergeKeys(left, right){
    if(left == null) return right;
    if(right == null) return left;
    if(Array.isArray(left) && Array.isArray(right)){
        const values = new Map();
        for(const value of left.concat(right)) values.set(String(value), value);
        return Array.from(values.values());
    }
    if(typeof left === 'object' && typeof right === 'object'){
        const merged = Object.assign({}, left);
        for(const key of Object.keys(right)) merged[key] = mergeKeys(merged[key], right[key]);
        return merged;
    }
    return right;
}

async function refreshFromDump(db, tables, ctx){
    for(const family of familiesFor(ctx)){
        if(typeof family.keysFromDump !== 'function') continue;
        const block = ctx && ctx.asOfBlock != null ? ctx.asOfBlock : 0;
        await guarded(db, family, block, ctx, async () => {
            let keys = null;
            for(const [table, rows] of dumpEntries(tables)){
                if(Array.isArray(family.tables) && !family.tables.includes(table)) continue;
                keys = mergeKeys(keys, await family.keysFromDump(table, rows, ctx));
            }
            if(keys != null) await family.apply(db, keys, familyContext(ctx, { direction: 1, asOfBlock: block }));
        });
    }
}

async function restartFamily(db, name, ctx){
    await resetSet(db, [findFamily(name, ctx)]);
}

async function restartAll(db, ctx){
    await resetSet(db, familiesFor(ctx), true);
    await writeMeta(db, { applied_block: '0' }, 0);
}

async function restartFamiliesReading(db, table, ctx){
    const selected = familiesFor(ctx).filter(family => Array.isArray(family.tables) && family.tables.includes(table));
    if(selected.length > 0) await resetSet(db, selected);
}

async function readiness(db, ctx){
    const families = familiesFor(ctx);
    const state = await readState(db, families, false);
    const result = {};
    for(const family of families) result[family.name] = {
        ready: state[family.name].ready,
        cursor: state[family.name].cursor,
        mode: family.mode || 'recompute'
    };
    return result;
}

module.exports = {
    loadFamilies, refreshForBlock, collectRange, applyRollback, refreshRange,
    refreshFamily, refreshFromDump, restartFamily, restartAll,
    restartFamiliesReading, readiness
};
