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
 * test/unit/db/database/pool_teardown.test.js
 *
 * A Database opens a real mariadb pool in its constructor, and a unit run has no
 * server: the dial fails and the pool schedules a ref'd retry timer. Left open,
 * those pools let retry timers fire inside later files, where a sinon fake clock
 * counts them as its own. The shared mocha setup ends each pool once the test
 * that built it is over, including the common case where the test swapped
 * db.pool for a stub and so could never have ended the real one itself.
 */

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const { getTestConfig } = require('../../../fixtures/config');
const Utility           = require('../../../../src/utility');
const Database          = require('../../../../src/db');

function makeDb() {
    const util = new Utility();
    sinon.stub(util, 'logError');
    return new Database('127.0.0.1', 1, 'xchain_btc_regtest', 'u', 'p', { config: getTestConfig(), util });
}

describe('unit-run database pools end with the test that built them', function () {

    const built = {};

    afterEach(() => sinon.restore());

    it('builds a Database, keeps its real pool, and swaps db.pool for a stub', function () {
        const db = makeDb();
        built.pool = db.pool;
        db.pool = { getConnection: sinon.stub().resolves({}) };
        assert.strictEqual(built.pool.closed, false);
    });

    it('finds that real pool ended once the test that built it was over', function () {
        assert.strictEqual(built.pool.closed, true);
    });
});
