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
 * Guards Mocha stdout and stderr against runner-hostile output lines.
 *
 ********************************************************************/

'use strict';

const path = require('path');
const { MAX_LINE, capText } = require('./line_cap.js');

const LINE_LIMIT = 8000;
const PREVIEW_LIMIT = 120;
const FIXTURE_DISABLE_ENV = 'XCHAIN_LINE_GUARD_FIXTURE_DISABLED';
const FIXTURE_TEST = path.resolve(__dirname, '../unit/repo_guards/line_length_guard.test.js');
const state = { currentTest: null, restores: [], violation: null };
const rawWrites = {};

function fixtureGuardDisabled(){
    if(process.env[FIXTURE_DISABLE_ENV] !== '1') return false;
    return process.argv.some((arg) => path.resolve(arg) === FIXTURE_TEST);
}

function textFromChunk(chunk){
    if(typeof chunk === 'string') return chunk;
    return Buffer.isBuffer(chunk) ? chunk.toString('utf8') : null;
}

function appendPreview(current, text, start){
    if(current.length >= PREVIEW_LIMIT) return current;
    return current + text.slice(start, start + PREVIEW_LIMIT - current.length);
}

function firstOversizedLine(text, lineState){
    if(lineState.length + text.length <= LINE_LIMIT){
        const newline = text.lastIndexOf('\n');
        if(newline === -1){
            lineState.preview = appendPreview(lineState.preview, text, 0);
            lineState.length += text.length;
        } else {
            lineState.length = text.length - newline - 1;
            lineState.preview = lineState.length ? text.slice(newline + 1, newline + 1 + PREVIEW_LIMIT) : '';
        }
        return null;
    }
    let start = 0;
    while(start <= text.length){
        const newline = text.indexOf('\n', start);
        const end = newline === -1 ? text.length : newline;
        const length = lineState.length + end - start;
        const preview = appendPreview(lineState.preview, text, start);
        if(length > LINE_LIMIT){
            return { length, preview };
        }
        if(newline === -1){
            lineState.length = length;
            lineState.preview = preview;
            return null;
        }
        lineState.length = 0;
        lineState.preview = '';
        start = newline + 1;
    }
    return null;
}

function verdictFor(streamName, line){
    const title = state.currentTest || '(no test was running)';
    return 'LINE-LENGTH GUARD: ' + streamName + ' line length ' + line.length +
        ' exceeded ' + LINE_LIMIT + ' while running "' + title + '"; preview: ' +
        JSON.stringify(line.preview);
}

function guardedWrite(streamName, stream, original, lineState, chunk, rest){
    const text = textFromChunk(chunk);
    const line = text === null ? null : firstOversizedLine(text, lineState);
    if(!line) return original.call(stream, chunk, ...rest);
    if(state.violation) return original.call(stream, capText(text, MAX_LINE), ...rest);
    const verdict = verdictFor(streamName, line);
    state.violation = { verdict };
    const result = original.call(stream, capText(text, MAX_LINE), ...rest);
    rawWrites.stderr.call(process.stderr, '\n' + verdict + '\n');
    const error = new Error(verdict);
    error.code = 'LINE_LENGTH_GUARD';
    throw error;
}

function guardStream(streamName, stream){
    const original = stream.write;
    const lineState = { length: 0, preview: '' };
    rawWrites[streamName] = original;
    stream.write = function(chunk, ...rest){
        return guardedWrite(streamName, this, original, lineState, chunk, rest);
    };
    return () => { stream.write = original; };
}

function installGuard(){
    if(fixtureGuardDisabled()) return;
    state.restores.push(guardStream('stdout', process.stdout));
    state.restores.push(guardStream('stderr', process.stderr));
}

function restoreGuard(){
    for(const restore of state.restores.splice(0)) restore();
}

installGuard();

const mochaHooks = {
    beforeEach(){
        state.currentTest = this.currentTest ? this.currentTest.fullTitle() : null;
    },
    afterEach(){
        state.currentTest = null;
    },
    afterAll(){
        restoreGuard();
        if(state.violation) throw new Error(state.violation.verdict);
    }
};

module.exports = { LINE_LIMIT, mochaHooks };
