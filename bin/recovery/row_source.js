'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const http = require('http');
const https = require('https');
const merkle = require('../../src/consensus/merkle.js');

const ARCHIVE_KINDS = Object.freeze([
    'matches', 'calls', 'rewards', 'bridge_transfers', 'policy_snapshots',
    'state_checkpoints', 'price_snapshots', 'price_tombstones', 'list_snapshots',
    'capability_snapshots'
]);
const PAGE_LIMIT = 1000;
const MAX_PAGES = 1000;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

function rowSourceArgs(argv){
    const sources = [];
    for(let i = 0; i < argv.length; i++){
        if(argv[i] !== '--row-source') continue;
        if(i + 1 >= argv.length || String(argv[i + 1]).startsWith('--'))
            throw new Error('--row-source requires a URL');
        sources.push(String(argv[++i]));
    }
    return sources;
}

function endpoint(source, head, cursor){
    let base = String(source).replace(/\/$/, '');
    let url = new URL(base + '/' + encodeURIComponent(String(head.network)) + '/' +
        encodeURIComponent(String(head.row_root).toLowerCase()));
    url.searchParams.set('limit', String(PAGE_LIMIT));
    if(cursor !== null) url.searchParams.set('cursor', String(cursor));
    return url;
}

function fetchJson(url){
    return new Promise((resolve, reject) => {
        const transport = url.protocol === 'https:' ? https : http;
        const request = transport.get(url, { headers: { accept: 'application/json' } }, response => {
            if(response.statusCode !== 200){
                response.resume();
                reject(new Error('HTTP ' + response.statusCode));
                return;
            }
            let bytes = 0;
            let chunks = [];
            response.on('data', chunk => {
                bytes += chunk.length;
                if(bytes > MAX_RESPONSE_BYTES){
                    request.destroy(new Error('response exceeds 16 MiB'));
                    return;
                }
                chunks.push(chunk);
            });
            response.on('end', () => {
                try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
                catch(e){ reject(new Error('response is not valid JSON')); }
            });
        });
        request.setTimeout(15000, () => request.destroy(new Error('request timed out')));
        request.on('error', reject);
    });
}

function exactRow(record){
    let raw = record && (record.row_json !== undefined ? record.row_json : record.rowJson);
    if(typeof raw !== 'string') throw new Error('row is missing row_json');
    let row;
    try { row = JSON.parse(raw); }
    catch(e){ throw new Error('row_json is not valid JSON'); }
    if(!row || Array.isArray(row) || typeof row !== 'object')
        throw new Error('row_json is not an object');
    if(JSON.stringify(row) !== raw)
        throw new Error('row_json is not canonical JSON');
    return row;
}

function bodyFromRows(rows, expectedCount){
    if(rows.length !== expectedCount)
        throw new Error('short body (' + rows.length + '/' + expectedCount + ' rows)');
    const body = {};
    let lastIndex = -1;
    for(const record of rows){
        let index = Number(record && (record.leaf_index !== undefined ? record.leaf_index : record.leafIndex));
        let kind = String(record && record.kind);
        if(!Number.isInteger(index) || index !== lastIndex + 1)
            throw new Error('row leaf indexes are not contiguous');
        if(!ARCHIVE_KINDS.includes(kind)) throw new Error('unknown archive row kind ' + kind);
        if(!body[kind]) body[kind] = [];
        body[kind].push(exactRow(record));
        lastIndex = index;
    }
    return body;
}

function rootHex(root, merkleImpl){
    if(typeof root === 'string') return root.toLowerCase();
    if(typeof merkleImpl.toHex === 'function') return merkleImpl.toHex(root).toLowerCase();
    return Buffer.from(root).toString('hex').toLowerCase();
}

class ArchiveRowSource {
    constructor(sources, opts){
        opts = opts || {};
        this.sources = (sources || []).slice();
        this.fetchJson = opts.fetchJson || fetchJson;
        this.merkle = opts.merkle || merkle;
    }

    async fetchBody(head){
        if(this.sources.length === 0) throw new Error('rows unavailable: no --row-source configured');
        const failures = [];
        for(const source of this.sources){
            try { return await this.fetchFrom(source, head); }
            catch(e){ failures.push((e && e.message) || String(e)); }
        }
        throw new Error('rows unavailable: ' + failures.join('; '));
    }

    async fetchFrom(source, head){
        let expectedCount = Number(head.row_count);
        if(!Number.isInteger(expectedCount) || expectedCount < 1)
            throw new Error('invalid chain ROW_COUNT');
        let cursor = null;
        let rows = [];
        for(let page = 0; page < MAX_PAGES; page++){
            let payload = await this.fetchJson(endpoint(source, head, cursor));
            if(payload && payload.body_json !== undefined){
                let body;
                try { body = JSON.parse(String(payload.body_json)); }
                catch(e){ throw new Error('body_json is not valid JSON'); }
                return this.verifyBody(head, body);
            }
            if(!payload || !Array.isArray(payload.rows)) throw new Error('response has no rows array');
            rows.push(...payload.rows);
            if(rows.length > expectedCount) throw new Error('body exceeds chain ROW_COUNT');
            let next = payload.next_cursor !== undefined ? payload.next_cursor : payload.nextCursor;
            if(next === undefined || next === null || next === '') break;
            cursor = next;
        }
        let rowBody = bodyFromRows(rows, expectedCount);
        let body = { v: 1, network: head.network,
            batch_seq: Number(head.match_batch_seq) };
        for(const kind of ARCHIVE_KINDS)
            if(rowBody[kind]) body[kind] = rowBody[kind];
        return this.verifyBody(head, body);
    }

    verifyBody(head, body){
        if(!this.merkle || typeof this.merkle.archiveRowRoot !== 'function')
            throw new Error('archive row Merkle helper is unavailable');
        let root = rootHex(this.merkle.archiveRowRoot(body), this.merkle);
        if(root !== String(head.row_root).toLowerCase()) throw new Error('ROW_ROOT mismatch');
        let count = ARCHIVE_KINDS.reduce((sum, kind) =>
            sum + (Array.isArray(body[kind]) ? body[kind].length : 0), 0);
        if(count !== Number(head.row_count))
            throw new Error('ROW_COUNT mismatch (' + count + ' != ' + head.row_count + ')');
        let matches = Array.isArray(body.matches) ? body.matches : [];
        if(matches.length !== Number(head.match_count))
            throw new Error('MATCH_COUNT mismatch (' + matches.length + ' != ' + head.match_count + ')');
        return { body, json: JSON.stringify(body) };
    }
}

module.exports = { ArchiveRowSource, ARCHIVE_KINDS, rowSourceArgs, bodyFromRows };
