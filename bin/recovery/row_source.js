'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const http = require('http');
const https = require('https');
const merkle = require('../../src/consensus/merkle.js');

// A row source is the hub rows route prefix (`<hub>/anchor/rows`) or the explorer's
// equivalent: this module appends `/<network>/<row_root>` and pages with `after` /
// `next_after`, the cursor pair the hub's rows route serves.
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
    if(cursor !== null) url.searchParams.set('after', String(cursor));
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
    let raw = record && record.row_json;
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

// The hub builds every archive with these three row lists present, even when empty,
// and recovery reads each one; rebuild them first so the body has the built shape.
function bodyFromRows(rows, head){
    const body = { v: 1, network: head.network, batch_seq: Number(head.match_batch_seq),
        matches: [], calls: [], rewards: [] };
    let lastIndex = -1;
    for(const record of rows){
        let index = Number(record && record.leaf_index);
        let kind = String(record && record.kind);
        if(!Number.isInteger(index) || index !== lastIndex + 1)
            throw new Error('row leaf indexes are not contiguous');
        if(!merkle.ARCHIVE_ROW_KINDS.includes(kind)) throw new Error('unknown archive row kind ' + kind);
        if(!body[kind]) body[kind] = [];
        body[kind].push(exactRow(record));
        lastIndex = index;
    }
    return body;
}

// A reply names the batch it serves; a source answering for another batch is
// refused before its rows are read.
function checkBatchReply(payload, head){
    if(payload.row_root !== undefined &&
       String(payload.row_root).toLowerCase() !== String(head.row_root).toLowerCase())
        throw new Error('source answered for another row root');
    if(payload.row_count !== undefined && Number(payload.row_count) !== Number(head.row_count))
        throw new Error('source row_count differs from the chain');
    if(payload.match_count !== undefined && Number(payload.match_count) !== Number(head.match_count))
        throw new Error('source match_count differs from the chain');
}

class ArchiveRowSource {
    constructor(sources, opts){
        opts = opts || {};
        this.sources = (sources || []).slice();
        this.fetchJson = opts.fetchJson || fetchJson;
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
        let chainCount = Number(head.row_count);
        if(!Number.isInteger(chainCount) || chainCount < 1)
            throw new Error('invalid chain ROW_COUNT');
        let cursor = null;
        let rows = [];
        for(let page = 0; page < MAX_PAGES; page++){
            let payload = await this.fetchJson(endpoint(source, head, cursor));
            if(!payload || !Array.isArray(payload.rows)) throw new Error('response has no rows array');
            checkBatchReply(payload, head);
            rows.push(...payload.rows);
            if(rows.length > chainCount) throw new Error('body exceeds chain ROW_COUNT');
            let next = payload.next_after;
            if(next === undefined || next === null) break;
            if(!Number.isInteger(next) || (cursor !== null && next <= cursor))
                throw new Error('next_after does not advance');
            cursor = next;
        }
        if(rows.length !== chainCount)
            throw new Error('short body (' + rows.length + '/' + chainCount + ' rows)');
        return this.verifyBody(head, bodyFromRows(rows, head));
    }

    verifyBody(head, body){
        if(merkle.archiveRowRoot(body) !== String(head.row_root).toLowerCase())
            throw new Error('ROW_ROOT mismatch');
        let count = merkle.archiveRowLeaves(body).length;
        if(count !== Number(head.row_count))
            throw new Error('ROW_COUNT mismatch (' + count + ' != ' + head.row_count + ')');
        if(body.matches.length !== Number(head.match_count))
            throw new Error('MATCH_COUNT mismatch (' + body.matches.length + ' != ' + head.match_count + ')');
        return { body, json: JSON.stringify(body) };
    }
}

module.exports = { ArchiveRowSource, rowSourceArgs, bodyFromRows };
