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
 * test/unit/security_patterns/helpers/schema_columns.js
 *
 * Every column of every table src/sql/ creates, read from the CREATE TABLE text itself so a
 * new table or a changed width reaches the strict binder without a hand list.
 *
 ********************************************************************/

'use strict';

const fs   = require('fs');
const path = require('path');

const SQL_DIR = path.resolve(__dirname, '../../../../src/sql');

const INT_RANGES = {
    tinyint:   [-128n, 127n, 255n],
    smallint:  [-32768n, 32767n, 65535n],
    mediumint: [-8388608n, 8388607n, 16777215n],
    int:       [-2147483648n, 2147483647n, 4294967295n],
    integer:   [-2147483648n, 2147483647n, 4294967295n],
    bigint:    [-9223372036854775808n, 9223372036854775807n, 18446744073709551615n],
};

const TEXT_BYTES = { tinytext: 255, text: 65535, mediumtext: 16777215, longtext: 4294967295,
    tinyblob: 255, blob: 65535, mediumblob: 16777215, longblob: 4294967295 };

// One column definition line: name, base type, optional (len[,scale]), then the rest.
const COLUMN_RE = /^\s*`?([A-Za-z_][A-Za-z0-9_]*)`?\s+([A-Za-z]+)\s*(?:\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\))?(.*)$/;
const NOT_COLUMN = /^(primary|unique|key|index|constraint|foreign|fulltext|spatial|check)$/i;

function describeColumn(m){
    const type = m[2].toLowerCase();
    const rest = (m[5] || '').toLowerCase();
    const col = { type, unsigned: /\bunsigned\b/.test(rest) };
    if(INT_RANGES[type]) col.kind = 'int';
    else if(type === 'decimal' || type === 'numeric'){ col.kind = 'decimal'; col.precision = Number(m[3] || 10); col.scale = Number(m[4] || 0); }
    else if(type === 'varchar' || type === 'char' || type === 'varbinary' || type === 'binary'){ col.kind = 'chars'; col.width = Number(m[3] || 1); }
    else if(TEXT_BYTES[type] !== undefined){ col.kind = 'bytes'; col.width = TEXT_BYTES[type]; }
    else col.kind = 'other';
    return col;
}

function parseCreateTables(sql, into){
    const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?(\w+)`?\s*\(([\s\S]*?)\n\s*\)\s*(?:ENGINE|;|DEFAULT|CHARSET|COLLATE|$)/gi;
    let m;
    while((m = re.exec(sql))){
        const cols = into[m[1].toLowerCase()] = into[m[1].toLowerCase()] || {};
        for(const raw of m[2].split('\n')){
            const line = raw.replace(/--.*$/, '');
            const cm = COLUMN_RE.exec(line);
            if(!cm || NOT_COLUMN.test(cm[1])) continue;
            cols[cm[1].toLowerCase()] = describeColumn(cm);
        }
    }
    return into;
}

let cached = null;

// { table: { column: { kind, type, width?, unsigned?, precision?, scale? } } }
function schemaColumns(){
    if(cached) return cached;
    const out = {};
    for(const file of fs.readdirSync(SQL_DIR).filter((f) => f.endsWith('.sql')).sort())
        parseCreateTables(fs.readFileSync(path.join(SQL_DIR, file), 'utf8'), out);
    cached = out;
    return out;
}

module.exports = { INT_RANGES, schemaColumns, parseCreateTables };
