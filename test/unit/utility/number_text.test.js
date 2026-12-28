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
 * Amount text of any length parses to the library's own answer, in time that
 * grows with its length.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert  = require('assert');
const mathjs  = require('mathjs');
const Utility = require('../../../src/utility');
const { parseNumber } = require('../../../src/utility/number_text.js');

// What a parse answers, down to its stored digits, or that it throws.
function answer(parse, text){
    let value;
    try { value = parse(text); } catch(e){ return 'throws'; }
    return [value.s, value.e, value.d ? value.d.join(',') : null].join('|');
}

const DIGITS = { x: '0123456789abcdefABCDEF', o: '01234567', b: '01' };
const POWERS = ['p0', 'p5', 'p-5', 'p53', 'p54', 'p-54', 'P+7', 'p-200', 'p1000', 'p-99999',
    'p9007199254740991', 'p-9007199254740993', 'p' + '9'.repeat(40)];
const PLAIN  = ['', ' ', 'NaN', 'Infinity', '-Infinity', '1.+5', '5.', '.5', '-.5', '1e5', '1E-7', '+3',
    '1_000', '1__0', '0x', '0b', '0o', '0x.', '0x_1', '0b12', '0xi8', 'i', '1i8', '0b1i0x5i9', '--0x1',
    '-0xffi8', 'abc0x1i32zz', '0b0b0x1i8', '0xffi', '0x80i8', '0x100i8', '9'.repeat(300), '0.' + '9'.repeat(300)];

// A fixed pseudo-random stream, so a failing text is the same on every run.
function stream(seed){
    return (limit) => {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        return (seed >>> 8) % limit;
    };
}

function randomText(pick){
    let kind   = 'xob'[pick(3)];
    let digits = () => Array.from({ length: [0, 1, 2, 5, 17, 40, 130][pick(7)] }, () => DIGITS[kind][pick(DIGITS[kind].length)]).join('');
    let text   = ['', '', '-', '+'][pick(4)] + '0' + (pick(4) ? kind : kind.toUpperCase()) + digits();
    if(pick(2)) text += '.' + digits();
    if(!pick(3)) text += POWERS[pick(POWERS.length)];
    if(!pick(6)) text += 'i' + ['', '8', '32', '64', '600'][pick(5)];
    if(!pick(8)){
        let at = pick(text.length + 1);
        text = text.slice(0, at) + ['_', 'i', '0b', '.', ' ', 'z', '-'][pick(7)] + text.slice(at);
    }
    return text;
}

describe('number text', function () {
    it('answers what the library answers, digit for digit', function () {
        this.timeout(60000);
        let pick = stream(7), texts = PLAIN.slice();
        for(let i = 0; i < 20000; i++) texts.push(randomText(pick));
        for(let text of texts)
            assert.strictEqual(answer((t) => parseNumber(t, 0), text), answer((t) => mathjs.bignumber(t), text), JSON.stringify(text));
    });

    it('hands every other type to the library', function () {
        for(let value of [5, 1.5, true, null, undefined, 10n, {}, [], mathjs.bignumber('7')])
            assert.strictEqual(answer((v) => parseNumber(v, 0), value), answer((v) => mathjs.bignumber(v), value));
    });

    for(let [name, text, verdict] of [
        ['whole',            '0x' + 'f'.repeat(200000), true],
        ['zero led',         '0x' + '0'.repeat(200000) + '1', true],
        ['fraction',         '0x0.' + 'f'.repeat(60000), true],
        ['repeated prefix',  '0b'.repeat(100000), false]
    ])
        it('judges a very long ' + name + ' text within four seconds', function () {
            this.timeout(4000);
            let util = new Utility();
            assert.strictEqual(util.bcparses(text), verdict);
            util.bcnum(text);
        });
});
