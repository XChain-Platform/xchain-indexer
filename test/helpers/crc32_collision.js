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

// Real CRC32 collisions for archive-forgery tests: solve a pad so a
// forged archive body carries the CRC32 an honest wrapper signed.

const zlib = require('zlib');

const PAD_LEN = 48;

function crc32(str){
    return zlib.crc32(Buffer.from(str, 'utf8')) >>> 0;
}

function xorMask(a, b){
    const s = new Set(a);
    for(const x of b){ if(s.has(x)) s.delete(x); else s.add(x); }
    return [...s];
}

// Solve a run of 'a'/'c' pad characters so `prefix + pad + suffix` has CRC32 `target`.
// CRC32 is affine over GF(2), so each pad flip XORs a fixed delta into the checksum.
function solveCrcPad(prefix, suffix, target){
    const base = 'a'.repeat(PAD_LEN);
    const crcOf = pad => crc32(prefix + pad + suffix);
    const c0 = crcOf(base);
    let rows = [];
    for(let i = 0; i < PAD_LEN; i++){
        const flipped = base.slice(0, i) + 'c' + base.slice(i + 1);
        rows.push({ delta: (crcOf(flipped) ^ c0) >>> 0, mask: [i] });
    }
    let basis = [];
    for(let bit = 31; bit >= 0; bit--){
        const pivot = rows.findIndex(r => (r.delta >>> bit) & 1);
        if(pivot < 0) continue;
        const p = rows.splice(pivot, 1)[0];
        rows = rows.map(r => ((r.delta >>> bit) & 1)
            ? { delta: (r.delta ^ p.delta) >>> 0, mask: xorMask(r.mask, p.mask) } : r);
        basis = basis.map(b => ((b.delta >>> bit) & 1)
            ? { delta: (b.delta ^ p.delta) >>> 0, mask: xorMask(b.mask, p.mask) } : b);
        basis.push(p);
    }
    let want = (c0 ^ target) >>> 0;
    let flips = [];
    for(const b of basis){
        const top = 31 - Math.clz32(b.delta);
        if((want >>> top) & 1){ want = (want ^ b.delta) >>> 0; flips = xorMask(flips, b.mask); }
    }
    if(want !== 0) throw new Error('pad has too little freedom to reach the target CRC32');
    const chars = base.split('');
    for(const i of flips) chars[i] = 'c';
    return chars.join('');
}

// Return a different JSON body with the same CRC32 as `honestJson`, after `mutate` edits it.
function forgeEqualCrcJson(honestJson, mutate){
    const archive = JSON.parse(honestJson);
    mutate(archive);
    archive.pad = '@@PAD@@';
    const [prefix, suffix] = JSON.stringify(archive).split('@@PAD@@');
    return prefix + solveCrcPad(prefix, suffix, crc32(honestJson)) + suffix;
}

function crc32Hex(str){
    return crc32(str).toString(16).padStart(8, '0');
}

module.exports = { solveCrcPad, forgeEqualCrcJson, crc32Hex };
