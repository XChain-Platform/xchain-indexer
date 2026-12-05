'use strict';

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const { performance } = require('perf_hooks');

function stringifyJsonSafe(value) {
    return JSON.stringify(value,
        (_key, item) => typeof item === 'bigint' ? item.toString() : item);
}

function elapsed(start) {
    return +(performance.now() - start).toFixed(3);
}

function aggregateStakeRows(util, rows) {
    let byKey = new Map();
    let byTick = new Map();
    for (const row of rows) {
        let pubkey = String(row.pubkey || '').toLowerCase();
        let tick = String(row.tick || '');
        if (!pubkey || !tick) continue;
        let key = pubkey + '|' + tick;
        byKey.set(key, util.bcadd(byKey.get(key) || '0', row.amount, 8));
        if (!byTick.has(tick)) byTick.set(tick, new Map());
        let stakers = byTick.get(tick);
        stakers.set(pubkey, util.bcadd(stakers.get(pubkey) || '0', row.amount, 8));
    }
    return { byKey, byTick };
}

function serializeStake(util, aggregate) {
    let stakeByPubkeyTick = Object.fromEntries(aggregate.byKey);
    let totalByTick = {};
    let stakersByTick = {};
    for (const [tick, stakers] of aggregate.byTick) {
        let total = '0';
        let values = [];
        for (const [pubkey, amount] of stakers) {
            total = util.bcadd(total, amount, 8);
            values.push({ pubkey, amount });
        }
        values.sort((a, b) => util.bcgt(b.amount, a.amount) ? 1
            : util.bcgt(a.amount, b.amount) ? -1 : a.pubkey.localeCompare(b.pubkey));
        totalByTick[tick] = total;
        stakersByTick[tick] = values.slice(0, 1000);
    }
    return { stakeByPubkeyTick, totalByTick, stakersByTick };
}

function measureStakeRows(util, rows) {
    let start = performance.now();
    let aggregate = aggregateStakeRows(util, rows);
    let aggregationMs = elapsed(start);
    start = performance.now();
    let snapshot = serializeStake(util, aggregate);
    let serializationMs = elapsed(start);
    start = performance.now();
    let jsonBytes = Buffer.byteLength(stringifyJsonSafe(snapshot));
    let jsonMs = elapsed(start);
    return { aggregationMs, serializationMs, jsonMs, jsonBytes };
}

function measureDelegationRows(rows) {
    let start = performance.now();
    let grouped = new Map();
    for (const row of rows) {
        let key = String(row.delegation_action_index || row.action_index);
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(row);
    }
    let aggregationMs = elapsed(start);
    start = performance.now();
    let jsonBytes = Buffer.byteLength(stringifyJsonSafe(Array.from(grouped)));
    let serializationMs = elapsed(start);
    return { aggregationMs, serializationMs, jsonBytes, groups: grouped.size };
}

async function timedQuery(query, sql, args = []) {
    let start = performance.now();
    let rows = await query(sql, args);
    return { rows, queryMs: elapsed(start) };
}

function jsonSafe(value) {
    return JSON.parse(stringifyJsonSafe(value));
}

module.exports = { measureStakeRows, measureDelegationRows, timedQuery, jsonSafe, stringifyJsonSafe };
