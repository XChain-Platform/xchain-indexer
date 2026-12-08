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

const { readCounts, addCounts, setCounts } = require('../store.js');

const EXACT_STATUSES = new Set(['valid', 'reverted', 'failed', 'out_of_resource']);
const SCOPES = [
    'total', 'exec_status', 'exec_caller', 'exec_method', 'exec_contract_calls',
    'exec_contract_last', 'exec_pair', 'exec_contract_callers'
];

function marks(length){
    return new Array(length).fill('?').join(',');
}

function padded(value){
    return String(value).padStart(20, '0');
}

function rotate(value, bits){
    return (value >>> bits) | (value << (32 - bits));
}

function sha256(text){
    const bytes = Array.from(Buffer.from(String(text), 'utf8'));
    const bitLength = bytes.length * 8;
    bytes.push(128);
    while(bytes.length % 64 !== 56) bytes.push(0);
    const high = Math.floor(bitLength / 0x100000000);
    const low = bitLength >>> 0;
    for(let shift = 24; shift >= 0; shift -= 8) bytes.push((high >>> shift) & 255);
    for(let shift = 24; shift >= 0; shift -= 8) bytes.push((low >>> shift) & 255);
    const constants = [
        0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
        0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
        0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
        0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
        0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
        0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
        0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
        0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
    ];
    const hash = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    for(let offset = 0; offset < bytes.length; offset += 64){
        const words = new Uint32Array(64);
        for(let i = 0; i < 16; i++) words[i] = ((bytes[offset + i * 4] << 24) |
            (bytes[offset + i * 4 + 1] << 16) | (bytes[offset + i * 4 + 2] << 8) |
            bytes[offset + i * 4 + 3]) >>> 0;
        for(let i = 16; i < 64; i++){
            const a = words[i - 15], b = words[i - 2];
            const s0 = rotate(a, 7) ^ rotate(a, 18) ^ (a >>> 3);
            const s1 = rotate(b, 17) ^ rotate(b, 19) ^ (b >>> 10);
            words[i] = (words[i - 16] + s0 + words[i - 7] + s1) >>> 0;
        }
        let [a,b,c,d,e,f,g,h] = hash;
        for(let i = 0; i < 64; i++){
            const s1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
            const choice = (e & f) ^ (~e & g);
            const first = (h + s1 + choice + constants[i] + words[i]) >>> 0;
            const s0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
            const majority = (a & b) ^ (a & c) ^ (b & c);
            const second = (s0 + majority) >>> 0;
            h=g; g=f; f=e; e=(d + first) >>> 0; d=c; c=b; b=a; a=(first + second) >>> 0;
        }
        const next = [a,b,c,d,e,f,g,h];
        for(let i = 0; i < 8; i++) hash[i] = (hash[i] + next[i]) >>> 0;
    }
    return hash.map(value => value.toString(16).padStart(8, '0')).join('');
}

function methodBucket(name){
    const characters = Array.from(String(name));
    if(characters.length <= 191) return String(name);
    return characters.slice(0, 160).join('') + '~' + sha256(name).slice(0, 30);
}

function statusBucket(status){
    if(EXACT_STATUSES.has(status)) return status;
    if(typeof status === 'string' && status.startsWith('invalid')) return 'invalid';
    return 'other';
}

function increment(map, key, actionIndex, amount = 1n){
    const old = map.get(key);
    const action = BigInt(String(actionIndex));
    map.set(key, {
        value: (old ? old.value : 0n) + amount,
        lastIndex: old && old.lastIndex > action ? old.lastIndex : action
    });
}

function emptyCollection(){
    return {
        executions: 0n, gas: 0n, constructors: 0n,
        statuses: new Map(), callers: new Map(), methods: new Map(),
        contractCalls: new Map(), contractLast: new Map(), pairs: new Map()
    };
}

function foldRows(rows){
    const result = emptyCollection();
    for(const row of rows){
        const action = BigInt(String(row.action_index));
        result.executions += 1n;
        result.gas += BigInt(String(row.gas_used));
        increment(result.statuses, statusBucket(row.status), action);
        increment(result.callers, padded(row.caller_id), action);
        if(row.method_name === 'constructor') result.constructors += 1n;
        else if(row.method_name != null) increment(result.methods, String(row.method_name), action);
        if(row.contract_index == null || String(row.contract_index) === String(row.action_index)) continue;
        const contract = padded(row.contract_index);
        const caller = padded(row.caller_id);
        increment(result.contractCalls, contract, action);
        increment(result.pairs, contract + ':' + caller, action);
        const prior = result.contractLast.get(contract);
        if(prior == null || action > prior) result.contractLast.set(contract, action);
    }
    return result;
}

function rowsFor(map, direction, keyTransform, lastTransform){
    return Array.from(map, ([key, row]) => ({
        bucket: keyTransform ? keyTransform(key) : key,
        value: String(row.value * direction),
        lastIndex: String(lastTransform ? lastTransform(key) : row.lastIndex)
    }));
}

async function collect(db, from, to, ctx){
    let sql = `SELECT e.action_index, e.contract_index, e.caller_id, e.method_name,
                      e.gas_used, s.status
                 FROM contract_executions e
                 LEFT JOIN index_statuses s ON (s.id=e.status_id)
                WHERE e.block_index >= ? AND e.block_index <= ?`;
    const args = [from, to];
    if(ctx && ctx.cursor != null){
        sql += ' AND e.action_index <= ?';
        args.push(ctx.cursor);
    }
    sql += ' ORDER BY e.action_index ASC';
    return foldRows(await db.doQueryStrict(sql, args));
}

async function pairCrossings(db, pairs, direction){
    const buckets = Array.from(pairs.keys()).sort();
    const old = await readCounts(db, 'exec_pair', buckets);
    const deltas = new Map();
    for(const bucket of buckets){
        const before = old.has(bucket) ? BigInt(old.get(bucket).value.split('.')[0]) : 0n;
        const after = before + pairs.get(bucket).value * direction;
        if(before === 0n && after !== 0n) deltas.set(bucket.slice(0, 20),
            (deltas.get(bucket.slice(0, 20)) || 0n) + 1n);
        if(before !== 0n && after === 0n) deltas.set(bucket.slice(0, 20),
            (deltas.get(bucket.slice(0, 20)) || 0n) - 1n);
    }
    return deltas;
}

async function applyNewestForward(db, newest, block){
    const buckets = Array.from(newest.keys()).sort();
    const old = await readCounts(db, 'exec_contract_last', buckets);
    const rows = buckets.map(bucket => {
        const incoming = newest.get(bucket);
        const prior = old.has(bucket) ? BigInt(old.get(bucket).value.split('.')[0]) : 0n;
        const value = incoming > prior ? incoming : prior;
        return { bucket, value: String(value), lastIndex: String(value) };
    });
    await setCounts(db, 'exec_contract_last', rows, block);
}

async function restoredMaxima(db, methods, contracts){
    const legs = [], args = [];
    if(methods.length){
        legs.push(`SELECT 'method' AS kind, e.method_name AS entity,
                          MAX(e.action_index) AS max_action
                     FROM contract_executions e
                    WHERE e.method_name IN (` + marks(methods.length) + `)
                    GROUP BY e.method_name`);
        args.push(...methods);
    }
    if(contracts.length){
        legs.push(`SELECT 'contract' AS kind, CAST(e.contract_index AS CHAR) AS entity,
                          MAX(e.action_index) AS max_action
                     FROM contract_executions e
                    WHERE e.contract_index IN (` + marks(contracts.length) + `)
                      AND e.contract_index <> e.action_index
                    GROUP BY e.contract_index`);
        args.push(...contracts.map(value => BigInt(value)));
    }
    if(legs.length === 0) return [];
    return db.doQueryStrict(legs.join(' UNION ALL '), args);
}

async function restoreNewest(db, keys, block){
    const methods = Array.from(keys.methods.keys()).sort();
    const contracts = Array.from(keys.contractLast.keys()).sort();
    const maxima = await restoredMaxima(db, methods, contracts);
    const methodMax = new Map(), contractMax = new Map();
    for(const row of maxima){
        if(row.kind === 'method') methodMax.set(methodBucket(row.entity), String(row.max_action));
        else contractMax.set(padded(row.entity), String(row.max_action));
    }
    const methodBuckets = methods.map(methodBucket);
    const current = await readCounts(db, 'exec_method', methodBuckets);
    await setCounts(db, 'exec_method', methodBuckets.map(bucket => ({
        bucket,
        value: current.has(bucket) ? current.get(bucket).value : '0',
        lastIndex: methodMax.get(bucket) || '0'
    })), block);
    await setCounts(db, 'exec_contract_last', contracts.map(bucket => ({
        bucket,
        value: contractMax.get(bucket) || '0',
        lastIndex: contractMax.get(bucket) || '0'
    })), block);
}

async function apply(db, keys, ctx){
    const direction = BigInt(ctx && ctx.direction === -1 ? -1 : 1);
    const block = ctx && ctx.asOfBlock != null ? ctx.asOfBlock : 0;
    const pairDeltas = await pairCrossings(db, keys.pairs, direction);
    const callers = await addCounts(db, 'exec_caller', rowsFor(keys.callers, direction, null, key => key), block);
    await addCounts(db, 'exec_pair', rowsFor(keys.pairs, direction, null, () => 0), block);
    await addCounts(db, 'exec_status', rowsFor(keys.statuses, direction, null, () => 0), block);
    await addCounts(db, 'exec_method', rowsFor(keys.methods, direction, methodBucket), block);
    await addCounts(db, 'exec_contract_calls', rowsFor(keys.contractCalls, direction, null, key => key), block);
    await addCounts(db, 'exec_contract_callers', Array.from(pairDeltas, ([bucket, value]) => ({
        bucket, value: String(value), lastIndex: bucket
    })), block);
    await addCounts(db, 'total', [
        { bucket: 'executions', value: String(keys.executions * direction), lastIndex: 0 },
        { bucket: 'exec_gas', value: String(keys.gas * direction), lastIndex: 0 },
        { bucket: 'exec_constructor', value: String(keys.constructors * direction), lastIndex: 0 },
        { bucket: 'exec_callers', value: String(callers.created - callers.removed), lastIndex: 0 }
    ], block);
    if(direction > 0n) await applyNewestForward(db, keys.contractLast, block);
    else await restoreNewest(db, keys, block);
}

async function backfillBatch(db, cursor, limit, ctx){
    const sql = `SELECT e.action_index, e.contract_index, e.caller_id, e.method_name,
                        e.gas_used, s.status
                   FROM contract_executions e
                   LEFT JOIN index_statuses s ON (s.id=e.status_id)
                  WHERE e.action_index > ? AND e.block_index <= ?
                  ORDER BY e.action_index ASC LIMIT ?`;
    const rows = await db.doQueryStrict(sql, [cursor, ctx.asOfBlock, limit]);
    const nextCursor = rows.length ? String(rows[rows.length - 1].action_index) : String(cursor);
    return { keys: foldRows(rows), nextCursor, done: rows.length < limit };
}

module.exports = {
    mode: 'delta', tables: ['contract_executions'], scopes: SCOPES,
    collect, apply, backfillBatch
};
