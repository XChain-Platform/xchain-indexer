// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

const CONTROL = /[\x00-\x1f\x7f-\x9f]/g;

function printable(value){
    try { return String(value); } catch (_) { return '[unprintable]'; }
}

function escapedControl(character){
    if(character === '\n') return '\\n';
    if(character === '\r') return '\\r';
    if(character === '\t') return '\\t';
    return '\\x' + character.charCodeAt(0).toString(16).padStart(2, '0');
}

function fieldLimit(max){
    try {
        const number = Number(max);
        return Number.isFinite(number) && number >= 0 ? Math.floor(number) : 128;
    } catch (_) { return 128; }
}

function logField(value, max = 128){
    const text = printable(value).replace(CONTROL, escapedControl);
    const limit = fieldLimit(max);
    if(text.length <= limit) return text;
    return text.slice(0, limit) + '...[' + (text.length - limit) + ' chars truncated]';
}

module.exports = { logField };
