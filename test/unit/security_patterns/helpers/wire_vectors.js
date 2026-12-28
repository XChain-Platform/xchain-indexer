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
 * test/unit/security_patterns/helpers/wire_vectors.js
 *
 * Wire strings for every format a dispatched handler declares: a baseline value per field
 * name, and the hostile values each field slot is replaced with in turn.
 *
 ********************************************************************/

'use strict';

const crypto = require('crypto');

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const P2PKH_VERSION = { 'BTC:mainnet': 0x00, 'LTC:mainnet': 0x30, 'DOGE:mainnet': 0x1e, 'DOGE:testnet': 0x71 };

function base58check(bytes){
    const sum = crypto.createHash('sha256').update(crypto.createHash('sha256').update(bytes).digest()).digest();
    let n = BigInt('0x' + Buffer.concat([bytes, sum.subarray(0, 4)]).toString('hex'));
    let out = '';
    while(n > 0n){ out = BASE58[Number(n % 58n)] + out; n /= 58n; }
    for(const b of bytes){ if(b !== 0) break; out = '1' + out; }
    return out;
}

// A P2PKH address valid on the chain, built from a fixed key hash and a per-call tag.
function addressFor(network, coin, tag = 0x11){
    const version = P2PKH_VERSION[coin + ':' + network] !== undefined ? P2PKH_VERSION[coin + ':' + network] : 0x6f;
    const body = Buffer.alloc(21, tag);
    body[0] = version;
    return base58check(body);
}

const ADDRESS = addressFor('regtest', 'BTC');

// Text each slot is replaced with. Each one has halted a block somewhere: amount text the
// legacy format check accepts but mathjs cannot parse, digit runs and exponents that Number()
// turns into Infinity, non-finite words, text past every VARCHAR and TEXT width, an empty
// field and an exponent a strict session refuses in an integer column, a fraction parseInt
// cannot read, malformed decimals, a fraction below zero and an index Number() rounds past 64 bits.
const HOSTILE = Object.freeze({
    unparsable_amount: '1.+5',
    digits_309:        '9'.repeat(309),
    exponent_309:      '1e309',
    infinity:          'Infinity',
    negative_infinity: '-Infinity',
    nan:               'NaN',
    text_300:          'A'.repeat(300),
    text_70000:        'B'.repeat(70000),
    astral:            '\u{1F600}'.repeat(3),
    empty:             '',
    tiny_exponent:     '1e-400',
    zero_exponent:     '0e999',
    leading_dot:       '.5',
    negative_places:   '-1,0',
    negative_fraction: '-0.4',
    near_u64:          '18446744073709551615',
});

const BASELINE_RULES = [
    [/^VERSION$/, null],
    [/^FIAT_|^ORACLE_/, ''],
    [/PUBKEY/, 'a'.repeat(64)],
    [/(^|_)SIG($|_)|SIGNATURE/, 'b'.repeat(128)],
    [/HASH|TX_ID|TXID/, 'c'.repeat(64)],
    [/^TICK$|_TICK$|^TICK_/, 'TEST'],
    [/ADDRESS$|DESTINATION|^SOURCE$|PUBLISHER|^OWNER$|CONTROLLER|RECIPIENT|^TO$|^FROM$/, 'ADDRESS'],
    [/MEMO|DESCRIPTION|LABEL|TEXT|MESSAGE|NAME|URL/, 'm'],
    [/OWNERSHIP|^LOCK_|^UNBIND$|^IS_/, '0'],
    [/COIN$|^CHAIN$|_CHAIN$/, 'BTC'],
    [/^NETWORK$/, 'regtest'],
    [/LIST$/, ''],
    [/B64|DATA|CODE|PARAMS|PAYLOAD|ARGS|JSON/, 'e30='],
    [/METHOD/, 'run'],
    [/EXPIRATION/, '1900000000'],
    [/TIMESTAMP/, '1800000000'],
    [/BTC_BLOCK_HEIGHT|ANCHOR_HEIGHT|SNAPSHOT_BLOCK|BLOCK_INDEX/, '100'],
    [/COUNT$/, '1'],
    [/^PAIR$/, 'BTC/USD'],
    [/^PRICE$/, '1'],
];

function baselineFor(field, version, address = ADDRESS, action = ''){
    if(action === 'ORDER' && field === 'GET_TICK') return 'OTHER';
    for(const [re, value] of BASELINE_RULES)
        if(re.test(field)) return value === null ? String(version) : value === 'ADDRESS' ? address : value;
    return '1';
}

const SPREAD_FIELDS = Object.freeze({
    'PRICE:0:0': ['ROUND', 'TIMESTAMP', 'ANCHOR_HEIGHT', 'PAIR_COUNT', 'PAIR', 'PRICE'],
    'PRICE:0:1': ['PUBKEY', 'SIG'],
});

// Field slots of one declared format. Known repeat groups contribute one physical example,
// so a named tail stays at its real wire position and every repeated slot is probed too.
function formatFields(template, action = '', version = ''){
    let spread = 0; const fields = [];
    for(const field of String(template).split('|')){
        if(field === '...') fields.push(...(SPREAD_FIELDS[action + ':' + version + ':' + spread++] || []));
        else fields.push(field);
    }
    return fields.filter((field) => field !== '...');
}

// Slot index each repeat marker stands at once the markers are dropped, so a sweep can insert
// a repeat group of any width there and probe every physical position after it.
function spreadSlots(template, action = '', version = ''){
    const out = []; let spread = 0; let count = 0;
    for(const field of String(template).split('|')){
        if(field === '...'){ count += (SPREAD_FIELDS[action + ':' + version + ':' + spread++] || []).length; out.push(count); }
        else if(field.endsWith('...')){ count++; out.push(count); }
        else count++;
    }
    return out;
}

// Every (action, version, fields) the handlers registered on this Actions instance declare.
function declaredFormats(actions, dispatched){
    const out = [];
    const byName = handlerNames(actions, dispatched);
    for(const [action, key] of byName){
        const formats = actions[key].formats || {};
        for(const version of Object.keys(formats))
            if(typeof formats[version] === 'string')
                out.push({ action, key, version, fields: formatFields(formats[version], action, version),
                    markers: spreadSlots(formats[version], action, version) });
    }
    return out;
}

// ACTION name -> Actions property, matched through the dispatch table's own spelling.
function handlerNames(actions, dispatched){
    const keys = Object.keys(actions).filter((k) => k.startsWith('action') && actions[k] && typeof actions[k].parse === 'function');
    const norm = (s) => s.replace(/_/g, '').toLowerCase();
    const out = new Map();
    for(const action of dispatched){
        const key = keys.find((k) => norm(k.slice('action'.length)) === norm(action));
        if(key) out.set(action, key);
    }
    return out;
}

function wire(action, fields, version, slot, value, address = ADDRESS){
    const parts = fields.map((f, i) => (i === slot ? value : baselineFor(f, version, address, action)));
    return action + '|' + parts.join('|');
}

module.exports = { ADDRESS, HOSTILE, addressFor, baselineFor, formatFields, declaredFormats, handlerNames, spreadSlots, wire };
