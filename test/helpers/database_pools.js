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
 * Ends the mariadb pools the unit suites open and never end.
 *
 * Every Database a test builds opens a real pool in its constructor, and the
 * pool dials at once. A unit run has no server, so the dial fails and the pool
 * schedules a ref'd 200 ms retry timer that outlives the test that made it; a
 * later file's sinon fake clock can then own that timer and count it as its own.
 * Most suites swap db.pool for a stub right after construction, so ending
 * db.pool in a suite's after() would end the stub and miss the real pool.
 *
 * So each pool is recorded as mariadb hands it out and ended once the test that
 * made it is over, or, for a pool built outside any test (at load or in a
 * before() hook), once the file that made it has finished. Ending a pool clears
 * its retry timer at once and makes an in-flight dial's failure a no-op.
 *
 ********************************************************************/

'use strict';

const path = require('path');

const TEST_FRAME = /(\/[^\s():]+\.test\.js):\d+:\d+/;
const resolved = require.resolve('mariadb', { paths: [path.join(__dirname, '..', '..', 'src', 'db')] });
const mariadb = require(resolved);
const state = { records: [], currentTest: null, currentFile: null, finishedFiles: new Set() };

// The test file a pool was built from, read off the stack: the frame names it
// whether the build happened in the file itself or in a helper it called.
function originFile(){
    const holder = {};
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 40;
    Error.captureStackTrace(holder, originFile);
    Error.stackTraceLimit = limit;
    const frame = String(holder.stack).split('\n').find((line) => TEST_FRAME.test(line));
    return frame ? frame.match(TEST_FRAME)[1] : null;
}

function createPool(...args){
    const pool = mariadb.createPool(...args);
    state.records.push({ pool, test: state.currentTest, file: originFile() });
    return pool;
}

// Ends the matching pools and drops them from the record. Not awaited: end()
// marks the pool closed and clears its timers synchronously, and its promise
// only waits on idle sockets.
function endPools(matches){
    const keep = [];
    for(const record of state.records){
        if(!matches(record)){ keep.push(record); continue; }
        if(!record.pool.closed) record.pool.end().catch(() => {});
    }
    state.records = keep;
}

// The bundled CommonJS build exports getters only, so neither assignment nor
// sinon can wrap createPool in place; the cached module is swapped for a plain
// copy before src/ first requires it.
require.cache[resolved].exports = Object.assign({}, mariadb, { createPool });

const mochaHooks = {
    beforeEach(){
        const file = this.currentTest ? this.currentTest.file : null;
        if(file !== state.currentFile){
            if(state.currentFile) state.finishedFiles.add(state.currentFile);
            state.currentFile = file;
            endPools((record) => !record.test && state.finishedFiles.has(record.file));
        }
        state.currentTest = this.currentTest || null;
    },
    afterEach(){
        const test = state.currentTest;
        state.currentTest = null;
        endPools((record) => record.test !== null && record.test === test);
    },
    afterAll(){
        state.currentTest = null;
        endPools(() => true);
    }
};

module.exports = { mochaHooks };
