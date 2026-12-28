/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 **********************************************************************
 * test/helpers/strict_columns.js
 *
 * A strict-session model of what a column stores, read from the shipped DDL, shared by
 * the regression suites that check a row writer's bound values against their columns.
 */

'use strict';

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');
const mathjs = require('mathjs');

const Database = require('../../src/db');

const SQL_DIR = path.join(__dirname, '../../src/sql');

// Column definition as the shipped DDL states it.
function columnSpec(table, column){
    const raw = fs.readFileSync(path.join(SQL_DIR, table + '.sql'), 'utf8');
    const parsed = Database.prototype.parseExpectedColumns.call(
        { stripSqlLineComments: Database.prototype.stripSqlLineComments }, raw);
    const col = parsed.find(c => c.name === column);
    assert.ok(col, table + '.' + column + ' is absent from its schema definition');
    return col.definition;
}

const U64_MAX = (1n << 64n) - 1n;

// Whether the server gives up on a decimal's exponent before converting it, measured on
// MariaDB 10.11: it keeps the leading digits that fit 64 bits (consuming one more at the
// 19-digit cutoff) and refuses once the exponent read so far is over 20 places from them.
function exponentRefused(raw){
    const parts = /^[+-]?(\d*)\.?(\d*)e([+-]?)(\d+)$/i.exec(raw);
    if(parts === null) return false;
    const digits = parts[1] + parts[2];
    let kept = digits.length;
    while(kept > 0 && BigInt(digits.slice(0, kept)) > U64_MAX) kept--;
    if(kept < digits.length && BigInt(digits.slice(0, kept) || 0) === U64_MAX / 10n) kept++;
    const shift = parts[1].length - kept;
    const sign = parts[3] === '-' ? -1 : 1;
    for(let i = 0; i < parts[4].length; i++){
        if(Number(parts[4].slice(0, i)) + sign * shift > 20) return true;
    }
    return false;
}

// Strict-session conversion of a bound value. A Number binds as its JavaScript text
// (NaN and Infinity unquoted), a string as itself. Integer columns take a plain decimal
// spelling rounded half away from zero inside the type's range; VARCHAR(n) takes at most
// n characters; NULL only where the column allows it.
function columnAccepts(table, column, value){
    const spec = columnSpec(table, column);
    if(value === null || value === undefined)
        return !/\bNOT\s+NULL\b/i.test(spec);
    const raw = String(value).trim();
    const text = /\bVARCHAR\((\d+)\)/i.exec(spec);
    if(text)
        return Array.from(String(value)).length <= Number(text[1]);
    const type = /\b(TINYINT|SMALLINT|MEDIUMINT|INT|BIGINT)\b/i.exec(spec);
    assert.ok(type, table + '.' + column + ' is neither an integer nor a VARCHAR column');
    const bits = { TINYINT: 8, SMALLINT: 16, MEDIUMINT: 24, INT: 32, BIGINT: 64 }[type[1].toUpperCase()];
    if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw))
        return false;
    if(typeof value === 'string' && exponentRefused(raw))
        return false;
    // The exact decimal against the half-units past each bound: rounding half away from
    // zero lands inside [lo, hi] exactly when lo - 0.5 < n < hi + 0.5. The construction keeps
    // every wire digit and the comparisons are exact; the bounds have at most 21 digits, well
    // inside the BigNumber precision their arithmetic rounds to. mathjs.round is no model
    // here: it first rounds to 12 decimals, so a fraction in [.4999999999995, .5) rounds up.
    const n = mathjs.bignumber(raw);
    const unsigned = /\bUNSIGNED\b/i.test(spec);
    const lo = unsigned ? mathjs.bignumber(0) : mathjs.bignumber(2).pow(bits - 1).neg();
    const hi = unsigned ? mathjs.bignumber(2).pow(bits).minus(1) : mathjs.bignumber(2).pow(bits - 1).minus(1);
    return n.isFinite() && n.gt(lo.minus(0.5)) && n.lt(hi.plus(0.5));
}

// The integer a strict session stores for a plain decimal spelling: the exact value rounded
// half away from zero, at any digit count.
function storedInteger(raw){
    return mathjs.bignumber(String(raw).trim()).toDecimalPlaces(0, mathjs.BigNumber.ROUND_HALF_UP);
}

module.exports = { columnSpec, columnAccepts, exponentRefused, storedInteger };
