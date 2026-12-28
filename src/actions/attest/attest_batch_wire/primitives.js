/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC, https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available; contact
 * legal@dankest.llc.
 *
 **********************************************************************
 *
 * ATTEST batch wire - refusals, codecs and the signed canonical
 *
 * A part of ../attest_batch_wire.js, the ATTEST v5/v6 batch wire. It is
 * byte-identical in both repos like the entry (xchain-hub src/lib/attest_batch_wire/,
 * xchain-indexer src/actions/attest/attest_batch_wire/), so it requires only node
 * stdlib and its sibling parts, never a path outside this directory.
 *
 * The small pieces both directions of the wire share: the structured refusal,
 * the canonical base64 decode, the CRC32, the batch key, and the canonical body
 * serializers the batch quorum signs.
 *
 ********************************************************************/

'use strict';

const crypto = require('crypto');
const zlib   = require('zlib');

const {
    ATTEST_BATCH_LEGACY_ROW_FIELDS, ATTEST_BATCH_ADMISSION_ROW_FIELDS, CANONICAL_BASE64
} = require('./constants.js');

/**
 * A structured refusal. Callers record the action invalid on it and must never
 * retry the bytes under a looser rule: that retry is how one node reads a batch
 * the next node rejects.
 * @param {string} reason one of FAIL
 * @param {*} [detail] optional diagnostic value, never consensus input
 * @returns {{ok:false, reason:string, status:string, detail:*}}
 */
function fail(reason, detail){
    return {
        ok:     false,
        reason: reason,
        status: 'invalid: ATTEST_BATCH (' + reason + ')',
        detail: (detail === undefined) ? null : detail
    };
}

/**
 * Decode a strictly canonical base64 string, or null when the input is not the
 * one canonical spelling of its own bytes.
 *
 * The re-encode comparison is the part that matters and the part a naive
 * implementation omits: the regex and the length check reject wrong CHARACTERS,
 * and only the round trip rejects a right-looking string whose final quantum
 * carries bits that decode to nothing ('QR==' and 'QQ==' both meaning 0x41).
 * @param {string} field
 * @returns {Buffer|null}
 */
function decodeCanonicalBase64(field){
    if(typeof field !== 'string')     return null;
    if(field.length === 0)            return null;
    if(field.length % 4 !== 0)        return null;
    if(!CANONICAL_BASE64.test(field)) return null;
    const buf = Buffer.from(field, 'base64');
    if(buf.length === 0)              return null;
    if(buf.toString('base64') !== field) return null;
    return buf;
}

// The three readers below take a value JSON.parse returned. They walk it with a list instead of
// calling themselves, so no answer depends on how deep a value is nested or on the stack size.

/**
 * The text String() gives a JSON value, or null for one String() cannot read: an object whose
 * own toString key hides the method, alone or inside a list.
 * @param {*} value
 * @returns {string|null}
 */
function textOf(value){
    const parts = [];
    const open  = [{ list: [value], at: 0 }];
    while(open.length > 0){
        const top = open[open.length - 1];
        if(top.at === top.list.length){ open.pop(); continue; }
        if(top.at > 0) parts.push(',');
        const item = top.list[top.at++];
        if(Array.isArray(item)){ open.push({ list: item, at: 0 }); continue; }
        if(item !== null && typeof item === 'object' && Object.prototype.hasOwnProperty.call(item, 'toString')) return null;
        // A list writes a missing item as nothing, while alone it has a text.
        if((item !== null && item !== undefined) || open.length === 1) parts.push(String(item));
    }
    return parts.join('');
}

/**
 * The number Number() gives a JSON value, NaN for one that has no text.
 * @param {*} value
 * @returns {number}
 */
function numberOf(value){
    if(value === null || typeof value !== 'object') return Number(value);
    const text = textOf(value);
    return text === null ? NaN : Number(text);
}

// Lists and plain objects are walked; anything else is one JSON.stringify call.
function isJsonContainer(value){
    if(value === null || typeof value !== 'object' || typeof value.toJSON === 'function') return false;
    return Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype;
}

function openJson(node, parts){
    const keys = Array.isArray(node) ? null : Object.keys(node);
    parts.push(keys ? '{' : '[');
    return { node, keys, size: (keys || node).length, at: 0, comma: '' };
}

/**
 * The exact string JSON.stringify(value) gives. The value must not contain itself.
 * @param {*} value
 * @returns {string|undefined}
 */
function jsonOf(value){
    if(!isJsonContainer(value)) return JSON.stringify(value);
    const parts = [];
    const open  = [openJson(value, parts)];
    while(open.length > 0){
        const top = open[open.length - 1];
        if(top.at === top.size){ parts.push(top.keys ? '}' : ']'); open.pop(); continue; }
        const key    = top.keys ? top.keys[top.at] : top.at;
        const child  = top.node[key];
        const nested = isJsonContainer(child);
        const text   = nested ? '' : JSON.stringify(child);
        top.at++;
        if(text === undefined && top.keys) continue;
        parts.push(top.comma, top.keys ? JSON.stringify(key) + ':' : '', text === undefined ? 'null' : text);
        top.comma = ',';
        if(nested) open.push(openJson(child, parts));
    }
    return parts.join('');
}

/**
 * CRC32 of a buffer as 8 lower-case hex characters. zlib.crc32 where the runtime
 * has it, else the same polynomial by hand, so two nodes on different Node minor
 * versions agree.
 * @param {Buffer} buf
 * @returns {string}
 */
function crc32Hex(buf){
    let n;
    if(typeof zlib.crc32 === 'function'){
        n = zlib.crc32(buf);
    } else {
        let c, crc = 0xFFFFFFFF;
        for(let i = 0; i < buf.length; i++){
            c = (crc ^ buf[i]) & 0xFF;
            for(let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
            crc = (crc >>> 8) ^ c;
        }
        n = (crc ^ 0xFFFFFFFF) >>> 0;
    }
    return (n >>> 0).toString(16).padStart(8, '0');
}

/**
 * The batch's identity on the wire: sha256 over the window it covers. This is
 * the correlation key a continuation names, so a v6 can find its head without
 * the publisher allocating a sequence number that two publishers could collide
 * on. Derived from signed window bounds alone, so every node computes it alike.
 * @param {{network:string, window_start:number|string, window_end:number|string}} window
 * @returns {string} 64 lower-case hex characters
 */
function computeBatchKey(window){
    const preimage = 'ATTESTBATCH:' + String(window.network) + ':' +
                     String(window.window_start) + ':' + String(window.window_end);
    return crypto.createHash('sha256').update(preimage, 'utf8').digest('hex');
}

/**
 * The row field set a batch is signed over and checked against, chosen by the
 * batch's OWN signed anchor: the admission set when `admissionEra(network,
 * btcBlockHeight)` is true, the legacy set otherwise.
 *
 * The era predicate is a parameter because this directory may require nothing
 * outside itself (the twins sit at different depths), so each repo passes its own
 * mirror_admission_gate.js isAdmissionEra, the BTC producer activation keyed by
 * network. It is keyed on the batch anchor and never on the reading node's height,
 * so a batch's field set is fixed the moment it is signed: a node replaying from
 * genesis, a node mid-roll and the publisher all pick the same set for the same
 * bytes. The height handed over is Number() of the value the header signs, which
 * is the value a verifier holds after checkBodyAgainstHead, so the two sides
 * evaluate the gate on one number.
 *
 * A missing predicate throws rather than defaulting: either default is a fork,
 * one against history and one against the flag day.
 * @param {string} network the batch's network
 * @param {number|string} btcBlockHeight the batch's signed BTC anchor
 * @param {function(string, number): boolean} admissionEra the repo's isAdmissionEra
 * @returns {string[]} ATTEST_BATCH_ADMISSION_ROW_FIELDS or ATTEST_BATCH_LEGACY_ROW_FIELDS
 */
function attestBatchRowFields(network, btcBlockHeight, admissionEra){
    requireAdmissionEra(admissionEra);
    return admissionEra(String(network), Number(btcBlockHeight)) === true
        ? ATTEST_BATCH_ADMISSION_ROW_FIELDS
        : ATTEST_BATCH_LEGACY_ROW_FIELDS;
}

// Refuse a call that brought no era predicate, before any byte is judged, so the
// omission fails the same way whatever the input is.
function requireAdmissionEra(admissionEra){
    if(typeof admissionEra !== 'function')
        throw new TypeError('attest_batch_wire: an admission-era predicate (mirror_admission_gate ' +
                            'isAdmissionEra) is required to choose the batch row field set');
}

// Rows reduced to the era's carried field set, in that set's order. A row object
// built ad hoc in two places drifts, and a drifted row changes the signed
// canonical, so every serializer below goes through here.
function normalizeBatchRows(window, fields){
    return (window.rows || []).map((r) => {
        const out = {};
        for(const f of fields)
            out[f] = (r[f] === undefined) ? null : r[f];
        return out;
    });
}

function windowRowFields(window, admissionEra){
    return attestBatchRowFields(window.network, window.btc_block_height, admissionEra);
}

function batchHeaderObject(window){
    return {
        network:          String(window.network),
        window_start:     Number(window.window_start),
        window_end:       Number(window.window_end),
        row_count:        Number(window.row_count),
        btc_block_height: Number(window.btc_block_height)
    };
}

/**
 * THE SIGNED BYTES of a batch: the window header plus its rows, and deliberately
 * NOT the signatures, which cannot sign themselves. Every batch signer signs this
 * exact string and every verifier rebuilds it from the reassembled body, so the
 * two sides agree without the compressed or chunked bytes ever entering the
 * preimage. Insertion order IS the field order in JSON.stringify, so the object
 * literal above is the canonical's definition; never reorder it.
 *
 * The row fields are the era's (attestBatchRowFields): below the admission
 * activation `admit_block_btc` is neither signed nor carried, so every batch
 * already on chain keeps the bytes its quorum signed.
 * @param {Object} window
 * @param {function(string, number): boolean} admissionEra the repo's isAdmissionEra
 * @returns {string}
 */
function buildAttestBatchCanonical(window, admissionEra){
    const header = batchHeaderObject(window);
    header.rows  = normalizeBatchRows(window, windowRowFields(window, admissionEra));
    return jsonOf(header);
}

/**
 * The full body a batch carries: the signed canonical's content plus the
 * signature set that covers it. This is the exact string both sides deflate and
 * inflate.
 * @param {Object} window the window to serialize
 * @param {function(string, number): boolean} admissionEra the repo's isAdmissionEra
 * @returns {string}
 */
function buildAttestBatchBody(window, admissionEra){
    const body = batchHeaderObject(window);
    body.rows  = normalizeBatchRows(window, windowRowFields(window, admissionEra));
    body.sigs  = (window.sigs || []).map((s) => ({
        pubkey: String(s.pubkey || '').toLowerCase(),
        sig:    String(s.sig || '').toLowerCase()
    }));
    return jsonOf(body);
}

module.exports = {
    fail,
    attestBatchRowFields,
    requireAdmissionEra,
    decodeCanonicalBase64,
    textOf,
    numberOf,
    jsonOf,
    crc32Hex,
    computeBatchKey,
    buildAttestBatchCanonical,
    buildAttestBatchBody
};
