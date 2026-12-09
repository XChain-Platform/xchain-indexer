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

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ACTIONS = path.join(__dirname, '../../../src/actions');

function sourceFiles(directory){
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const target = path.join(directory, entry.name);
        if(entry.isDirectory()) return sourceFiles(target);
        return entry.isFile() && entry.name.endsWith('.js') ? [target] : [];
    });
}

function loggerCalls(source){
    const calls = [];
    for(let start = source.indexOf('getLogger().'); start >= 0; start = source.indexOf('getLogger().', start + 1)){
        const end = source.indexOf(');', start);
        if(end >= 0) calls.push(source.slice(start, end + 2));
    }
    return calls;
}

describe('security pattern: action status log fields @regression @tier1', function(){
    it('wraps concatenated TICK, SOURCE and DESTINATION fields with logField', function(){
        const raw = [];
        for(const file of sourceFiles(ACTIONS)){
            for(const call of loggerCalls(fs.readFileSync(file, 'utf8'))){
                if(!call.includes("' : '")) continue;
                const withoutWrapped = call.replace(/logField\([^)]*\)/g, '');
                if(/\[['\"](?:TICK|SOURCE|DESTINATION)['\"]\]/.test(withoutWrapped))
                    raw.push(path.relative(ACTIONS, file) + ': ' + call.replace(/\s+/g, ' ').slice(0, 180));
            }
        }
        assert.deepStrictEqual(raw, [], 'raw status fields:\n' + raw.join('\n'));
    });
});
