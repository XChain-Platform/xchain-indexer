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
 * XChain Indexer - Number text
 *
 * Reads a number text into a bignumber exactly as mathjs.bignumber does, in time that
 * grows with its length.
 *
 ********************************************************************/

'use strict';

const mathjs = require('mathjs');

// Texts up to this length go straight to the library, whose cost is negligible there.
const SHORT_TEXT_MAX_CHARS = 128;

// The library's own grammar, after the sign and the digit separators are removed.
const DECIMAL_TEXT = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const RADIX_TEXT   = /^(?:0x(?:[0-9a-f]+(?:\.[0-9a-f]*)?|\.[0-9a-f]+)|0b(?:[01]+(?:\.[01]*)?|\.[01]+)|0o(?:[0-7]+(?:\.[0-7]*)?|\.[0-7]+))(?:p[+-]?\d+)?$/i;
const BITS_PER_DIGIT = { x: 4, o: 3, b: 1 };

function isHexDigit(code){
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
}

// The first word size suffix the library acts on ('0xffi8'), anywhere in the text: what
// /(0[box][0-9a-fA-F]*)i([0-9]*)/ matches, read without its restart at every '0b'.
function wordSizeParts(text){
    for(let at = text.indexOf('i'); at !== -1; at = text.indexOf('i', at + 1)){
        let run = at;
        while(run > 0 && isHexDigit(text.charCodeAt(run - 1))) run--;
        let from = -1;
        if(run >= 2 && text[run - 2] === '0' && (text[run - 1] === 'x' || text[run - 1] === 'o')) from = run - 2;
        else {
            let inRun = text.slice(run, at).indexOf('0b');
            if(inRun !== -1) from = run + inRun;
        }
        if(from === -1) continue;
        let end = at + 1;
        while(end < text.length && text.charCodeAt(end) >= 48 && text.charCodeAt(end) <= 57) end++;
        return { digits: text.slice(from, at), size: Number(text.slice(at + 1, end)) };
    }
    return null;
}

// The exact value of an unsigned radix text. A fraction of n binary places is n decimal
// places, so every value here is a whole number over a power of ten.
function radixValue(text, negative){
    let sign  = negative ? '-' : '';
    let power = text.search(/p/i);
    let body  = text.slice(2, power === -1 ? text.length : power);
    let [whole, fraction = ''] = body.split('.');
    let digits = BigInt(text.slice(0, 2).toLowerCase() + whole + fraction);
    if(digits === 0n) return new mathjs.BigNumber(sign + '0');
    let places = BITS_PER_DIGIT[text[1].toLowerCase()] * fraction.length;
    digits *= 5n ** BigInt(places);
    if(power === -1) return new mathjs.BigNumber(sign + digits.toString() + 'e-' + places);
    // The library's own power of two, taken from the text of 1. It rounds the product to its
    // working precision from the 54th power on and keeps every digit below that.
    let factor = new mathjs.BigNumber('0x1' + text.slice(power));
    if(Math.abs(Number(text.slice(power + 1))) >= 54)
        return new mathjs.BigNumber(sign + digits.toString() + 'e-' + places).times(factor);
    let [significand, scale] = factor.toExponential().split('e');
    let [lead, rest = ''] = significand.split('.');
    digits *= BigInt(lead + rest);
    return new mathjs.BigNumber(sign + digits.toString() + 'e' + (Number(scale) - rest.length - places));
}

// new mathjs.BigNumber(text): throws on the same texts.
function plainValue(text){
    let unsigned = /^[+-]/.test(text) ? text.slice(1) : text;
    if(unsigned.includes('_')) unsigned = unsigned.replace(/(\d)_(?=\d)/g, '$1');
    if(!DECIMAL_TEXT.test(unsigned) && RADIX_TEXT.test(unsigned)) return radixValue(unsigned, text[0] === '-');
    return new mathjs.BigNumber(text);
}

/**
 * The bignumber mathjs.bignumber(value) answers, or its throw, for any value.
 * @param {*} value    what the caller holds; only a long text takes the route here
 * @param {number} [shortest] texts up to this length use the library (a test passes 0)
 * @returns {Object} a mathjs bignumber
 */
function parseNumber(value, shortest = SHORT_TEXT_MAX_CHARS){
    if(typeof value !== 'string' || value.length <= shortest) return mathjs.bignumber(value);
    let word = wordSizeParts(value);
    if(word === null) return plainValue(value);
    // A word size suffix reads its digits as two's complement of that many bits.
    let number = plainValue(word.digits);
    let limit  = new mathjs.BigNumber(2).pow(word.size);
    if(number.gt(limit.sub(1))) throw new SyntaxError('number text is out of range for its word size');
    return number.gte(new mathjs.BigNumber(2).pow(word.size - 1)) ? number.sub(limit) : number;
}

module.exports = { parseNumber };
