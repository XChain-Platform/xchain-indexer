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
 * test/unit/security_patterns/helpers/strict_binder.js
 *
 * The statement checks the strict MariaDB session applies inside the block transaction,
 * modelled for the bind list doQuery hands the driver. A non-finite number is written as a
 * bare identifier the server refuses; an INSERT or UPDATE value that does not fit its
 * schema column fails under strict mode. Either one throws out of the block loop.
 *
 ********************************************************************/

'use strict';

const { INT_RANGES, schemaColumns } = require('./schema_columns.js');

class StrictBindError extends Error {
    constructor(kind, detail){
        super(kind + ': ' + detail);
        this.name = 'StrictBindError';
        this.kind = kind;
    }
}

// doQuery's own normalisation: boxed values (BigNumber and the like) bind as their text.
function normalizeArgs(args){
    return (Array.isArray(args) ? args : []).map((a) =>
        (a !== null && a !== undefined && typeof a === 'object' && !Buffer.isBuffer(a)) ? a.toString() : a);
}

function intFits(col, text){
    // A short plain fraction stores rounded half away from zero.
    if(/^-?\d{0,15}\.\d+$/.test(text)){
        const n = Number(text);
        return intFits(col, String(Math.sign(n) * Math.round(Math.abs(n))));
    }
    if(!/^-?\d+$/.test(text)) return false;
    const [min, max, umax] = INT_RANGES[col.type];
    const v = BigInt(text);
    return col.unsigned ? (v >= 0n && v <= umax) : (v >= min && v <= max);
}

function decimalFits(col, text){
    const m = /^-?(\d*)(?:\.(\d*))?$/.exec(text);
    return Boolean(m) && text !== '' && text !== '-' && m[1].replace(/^0+/, '').length <= col.precision - col.scale;
}

// Why a bound value cannot be stored in this column, or null when it fits.
function misfit(col, value){
    if(value === null || value === undefined || typeof value === 'boolean' || Buffer.isBuffer(value)) return null;
    if(col.kind === 'int' || col.kind === 'decimal'){
        const text = typeof value === 'number' ? (Number.isInteger(value) ? BigInt(value).toString() : String(value)) : String(value).trim();
        // A number binds as a decimal literal, whose sign an unsigned column reads before rounding.
        if(col.kind === 'int' && typeof value === 'number' && !Number.isInteger(value)){
            if(/e/.test(text)) return null;
            return (col.unsigned && value < 0) || !intFits(col, text) ? 'out of range or not numeric' : null;
        }
        return (col.kind === 'int' ? intFits(col, text) : decimalFits(col, text)) ? null : 'out of range or not numeric';
    }
    const s = String(value);
    if(col.kind === 'chars' && [...s].length > col.width) return 'longer than ' + col.width + ' characters';
    if(col.kind === 'bytes' && Buffer.byteLength(s.replace(/ +$/, ''), 'utf8') > col.width) return 'longer than ' + col.width + ' bytes';
    return null;
}

// Split a parenthesised list on its top-level commas.
function splitTop(text){
    const out = []; let depth = 0; let cur = ''; let quote = null;
    for(const ch of text){
        if(quote){ cur += ch; if(ch === quote) quote = null; continue; }
        if(ch === '\'' || ch === '"' || ch === '`'){ quote = ch; cur += ch; continue; }
        if(ch === '(') depth++;
        if(ch === ')') depth--;
        if(ch === ',' && depth === 0){ out.push(cur.trim()); cur = ''; continue; }
        cur += ch;
    }
    if(cur.trim() !== '') out.push(cur.trim());
    return out;
}

function placeholdersBefore(sql, index){
    return (sql.slice(0, index).match(/\?/g) || []).length;
}

function assignmentTargets(text, offset){
    const out = []; let argIndex = offset;
    for(const part of splitTop(text)){
        const m = /^`?(\w+)`?\s*=\s*\?$/.exec(part);
        if(m) out.push([m[1].toLowerCase(), argIndex]);
        argIndex += (part.match(/\?/g) || []).length;
    }
    return out;
}

function valuesTargets(sql, columns, valuesIndex){
    const out = []; let cursor = valuesIndex;
    while(cursor < sql.length){
        while(/[\s,]/.test(sql[cursor] || '')) cursor++;
        if(sql[cursor] !== '(') break;
        let depth = 1; let quote = null; let end = cursor + 1;
        for(; end < sql.length && depth > 0; end++){
            const ch = sql[end];
            if(quote){ if(ch === quote) quote = null; continue; }
            if(ch === '\'' || ch === '"' || ch === '`'){ quote = ch; continue; }
            if(ch === '(') depth++;
            if(ch === ')') depth--;
        }
        const body = sql.slice(cursor + 1, end - 1);
        let argIndex = placeholdersBefore(sql, cursor + 1);
        splitTop(body).forEach((expr, i) => {
            if(expr === '?' && columns[i]) out.push([columns[i], argIndex]);
            argIndex += (expr.match(/\?/g) || []).length;
        });
        cursor = end;
    }
    return out;
}

// [column, argIndex] pairs for the values an INSERT or UPDATE stores.
function storedTargets(sql){
    const ins = /^\s*(?:INSERT|REPLACE)\s+(?:IGNORE\s+)?INTO\s+`?(\w+)`?\s*\(([^)]*)\)\s*VALUES\s*/i.exec(sql);
    if(ins){
        const cols = splitTop(ins[2]).map((c) => c.replace(/`/g, '').toLowerCase());
        const ignore = /INSERT\s+IGNORE/i.test(sql);
        const out = valuesTargets(sql, cols, ins.index + ins[0].length);
        const duplicate = /\bON\s+DUPLICATE\s+KEY\s+UPDATE\s+([\s\S]*)$/i.exec(sql);
        if(duplicate) out.push(...assignmentTargets(duplicate[1], placeholdersBefore(sql, duplicate.index + duplicate[0].indexOf(duplicate[1]))));
        return { table: ins[1].toLowerCase(), targets: ignore ? [] : out };
    }
    const insertSet = /^\s*(?:INSERT|REPLACE)\s+(?:IGNORE\s+)?INTO\s+`?(\w+)`?\s+SET\s+([\s\S]*?)(?:\s+ON\s+DUPLICATE\s+KEY\s+UPDATE\s+|$)/i.exec(sql);
    if(insertSet){
        const ignore = /INSERT\s+IGNORE/i.test(sql);
        const offset = placeholdersBefore(sql, insertSet.index + insertSet[0].indexOf(insertSet[2]));
        const out = assignmentTargets(insertSet[2], offset);
        const duplicate = /\bON\s+DUPLICATE\s+KEY\s+UPDATE\s+([\s\S]*)$/i.exec(sql);
        if(duplicate) out.push(...assignmentTargets(duplicate[1], placeholdersBefore(sql, duplicate.index + duplicate[0].indexOf(duplicate[1]))));
        return { table: insertSet[1].toLowerCase(), targets: ignore ? [] : out };
    }
    const upd = /^\s*UPDATE\s+`?(\w+)`?\s+SET\s+([\s\S]*?)(?:\s+WHERE\s|$)/i.exec(sql);
    if(!upd) return null;
    const offset = placeholdersBefore(sql, upd.index + upd[0].indexOf(upd[2]));
    return { table: upd[1].toLowerCase(), targets: assignmentTargets(upd[2], offset) };
}

// Throws StrictBindError where the server would refuse this statement; returns the args.
function checkStatement(sql, rawArgs){
    const args = normalizeArgs(rawArgs);
    args.forEach((a, i) => {
        if(typeof a === 'number' && !Number.isFinite(a))
            throw new StrictBindError('non-finite bind', 'arg ' + i + ' = ' + a + ' in ' + String(sql).replace(/\s+/g, ' ').slice(0, 120));
        if(typeof a === 'bigint') return;
    });
    const stored = storedTargets(String(sql || ''));
    const table = stored && schemaColumns()[stored.table];
    if(table){
        for(const [column, i] of stored.targets){
            const col = table[column];
            const why = col && misfit(col, args[i]);
            if(why) throw new StrictBindError('column misfit', stored.table + '.' + column + ' ' + why);
        }
    }
    return args;
}

module.exports = { StrictBindError, checkStatement, misfit, storedTargets };
