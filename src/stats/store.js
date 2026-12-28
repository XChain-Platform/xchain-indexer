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

const decimal = require('./decimal.js');
const { SHARED_BUCKET_OWNERS, deleteStatsCounts, deleteStatsMembers } = require('./rows.js');

function marks(length){
    return new Array(length).fill('?').join(',');
}

function unique(values){
    return Array.from(new Set(values.map(String))).sort();
}

function lastIndex(row){
    return row.lastIndex == null ? row.last_index : row.lastIndex;
}

function greaterIndex(left, right){
    const a = BigInt(left || 0);
    const b = BigInt(right || 0);
    return a >= b ? String(a) : String(b);
}

async function readCounts(db, scope, buckets){
    const wanted = unique(Array.isArray(buckets) ? buckets : []);
    const found = new Map();
    if(wanted.length === 0) return found;
    const sql = 'SELECT bucket, value, last_index, updated_block FROM stats_counts ' +
        'WHERE scope=? AND bucket IN (' + marks(wanted.length) + ') ORDER BY bucket ASC';
    const rows = await db.doQueryStrict(sql, [scope].concat(wanted));
    for(const row of rows) found.set(String(row.bucket), {
        bucket: String(row.bucket),
        value: decimal.toFixed18(row.value),
        lastIndex: String(row.last_index),
        updatedBlock: String(row.updated_block)
    });
    return found;
}

function combineDeltas(deltas){
    const combined = new Map();
    for(const row of (Array.isArray(deltas) ? deltas : [])){
        const bucket = String(row.bucket);
        const prior = combined.get(bucket);
        combined.set(bucket, {
            bucket,
            value: prior ? decimal.add(prior.value, row.value) : decimal.toFixed18(row.value),
            lastIndex: prior ? greaterIndex(prior.lastIndex, lastIndex(row)) : String(lastIndex(row) || 0)
        });
    }
    return combined;
}

function requireOwnedBuckets(scope, buckets){
    const owners = SHARED_BUCKET_OWNERS[scope];
    if(!owners) return;
    for(const bucket of buckets) if(!Object.prototype.hasOwnProperty.call(owners, bucket))
        throw new Error('Stats bucket ' + scope + '/' + bucket + ' names no owner in SHARED_BUCKET_OWNERS');
}

async function replaceCounts(db, scope, buckets, rows, block){
    if(buckets.length === 0) return;
    requireOwnedBuckets(scope, buckets);
    await deleteStatsCounts(db, scope, buckets);
    if(rows.length === 0) return;
    const tuple = '(?,?,?,?,?)';
    const sql = 'INSERT INTO stats_counts (scope, bucket, value, last_index, updated_block) VALUES ' +
        rows.map(() => tuple).join(',');
    const args = [];
    for(const row of rows) args.push(scope, row.bucket, row.value, row.lastIndex, block);
    await db.doQueryStrict(sql, args);
}

async function addCounts(db, scope, deltas, block){
    const combined = combineDeltas(deltas);
    const buckets = Array.from(combined.keys()).sort();
    const old = await readCounts(db, scope, buckets);
    const rows = [];
    let created = 0;
    let removed = 0;
    for(const bucket of buckets){
        const before = old.get(bucket);
        const delta = combined.get(bucket);
        const value = before ? decimal.add(before.value, delta.value) : delta.value;
        if(decimal.cmp(value, '0') === 0){
            if(before) removed += 1;
            continue;
        }
        if(!before) created += 1;
        rows.push({
            bucket,
            value,
            lastIndex: before ? greaterIndex(before.lastIndex, delta.lastIndex) : delta.lastIndex
        });
    }
    await replaceCounts(db, scope, buckets, rows, block);
    return { created, removed };
}

function valueRows(values){
    if(Array.isArray(values)) return values.map(row => Object.assign({}, row));
    if(values instanceof Map) return Array.from(values, ([bucket, value]) =>
        typeof value === 'object' ? Object.assign({ bucket }, value) : { bucket, value });
    return Object.keys(values || {}).map(bucket => {
        const value = values[bucket];
        return typeof value === 'object' ? Object.assign({ bucket }, value) : { bucket, value };
    });
}

async function setCounts(db, scope, values, block){
    const input = valueRows(values).sort((a, b) => String(a.bucket).localeCompare(String(b.bucket)));
    const buckets = unique(input.map(row => row.bucket));
    const old = await readCounts(db, scope, buckets);
    const rows = input.filter(row => decimal.cmp(row.value, '0') !== 0).map(row => ({
        bucket: String(row.bucket),
        value: decimal.toFixed18(row.value),
        lastIndex: String(lastIndex(row) || 0)
    }));
    await replaceCounts(db, scope, buckets, rows, block);
    return old;
}

function memberRows(rows){
    if(rows instanceof Map) return Array.from(rows, ([id, row]) => [String(id), row]);
    if(!Array.isArray(rows)) return Object.keys(rows || {}).map(id => [String(id), rows[id]]);
    return rows.map(row => [String(row.entity_id == null ? row.entityId : row.entity_id), row]);
}

function normalizeMember(id, row){
    if(!row || row.absent || row.present === false || row.buckets == null) return null;
    return { entityId: id, state: row.state == null ? null : String(row.state), buckets: String(row.buckets) };
}

function bucketWeights(source){
    const weights = new Map();
    if(!source) return weights;
    for(const line of String(source).split('\n')){
        if(!line) continue;
        const colon = line.indexOf(':');
        if(colon < 1) throw new TypeError('Invalid member bucket: ' + line);
        const scope = line.slice(0, colon);
        let bucket = line.slice(colon + 1);
        let weight = '1';
        const equals = bucket.lastIndexOf('=');
        if(equals >= 0){
            weight = bucket.slice(equals + 1);
            bucket = bucket.slice(0, equals);
        }
        const key = scope + '\n' + bucket;
        weights.set(key, decimal.add(weights.get(key) || '0', weight));
    }
    return weights;
}

function memberDeltas(before, after, entityId, grouped){
    const oldWeights = bucketWeights(before && before.buckets);
    const newWeights = bucketWeights(after && after.buckets);
    const keys = new Set([...oldWeights.keys(), ...newWeights.keys()]);
    for(const key of keys){
        const split = key.indexOf('\n');
        const scope = key.slice(0, split);
        const bucket = key.slice(split + 1);
        const value = decimal.sub(newWeights.get(key) || '0', oldWeights.get(key) || '0');
        if(decimal.cmp(value, '0') === 0) continue;
        if(!grouped.has(scope)) grouped.set(scope, []);
        grouped.get(scope).push({ bucket, value, lastIndex: entityId });
    }
}

async function readMembers(db, scope, ids){
    if(ids.length === 0) return new Map();
    const sql = 'SELECT entity_id, state, buckets FROM stats_members WHERE scope=? AND entity_id IN (' +
        marks(ids.length) + ') ORDER BY entity_id ASC';
    const rows = await db.doQueryStrict(sql, [scope].concat(ids));
    return new Map(rows.map(row => [String(row.entity_id), {
        entityId: String(row.entity_id), state: row.state == null ? null : String(row.state), buckets: String(row.buckets)
    }]));
}

async function writeMembers(db, scope, changed, block){
    if(changed.length === 0) return;
    const ids = changed.map(item => item[0]);
    await deleteStatsMembers(db, scope, ids);
    const present = changed.filter(item => item[1]);
    if(present.length === 0) return;
    const sql = 'INSERT INTO stats_members (scope, entity_id, state, buckets, updated_block) VALUES ' +
        present.map(() => '(?,?,?,?,?)').join(',');
    const args = [];
    for(const [id, row] of present) args.push(scope, id, row.state, row.buckets, block);
    await db.doQueryStrict(sql, args);
}

async function applyMembers(db, scope, rows, block){
    if(SHARED_BUCKET_OWNERS[scope]) throw new Error('Stats members need a scope of their own, not ' + scope);
    const requested = memberRows(rows).map(([id, row]) => [id, normalizeMember(id, row)])
        .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
    const old = await readMembers(db, scope, requested.map(item => item[0]));
    const changed = [];
    const grouped = new Map();
    for(const [id, next] of requested){
        const prior = old.get(id) || null;
        if((prior && next && prior.state === next.state && prior.buckets === next.buckets) || (!prior && !next)) continue;
        changed.push([id, next]);
        memberDeltas(prior, next, id, grouped);
    }
    await writeMembers(db, scope, changed, block);
    const counts = {};
    for(const countScope of Array.from(grouped.keys()).sort())
        counts[countScope] = await addCounts(db, countScope, grouped.get(countScope), block);
    return { changed: changed.length, counts };
}

module.exports = { readCounts, addCounts, setCounts, applyMembers };
