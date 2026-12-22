/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC, https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available; contact
 * legal@dankest.llc.
 *
 **********************************************************************
 *
 * The ownership escrow arming audit must never read a failed query as zero
 * conflicts, and must stop at once when a database cannot be reached. A real
 * Database runs over a stand-in pool, so its own query paths decide each case.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const Database = require('../../../../src/db');
const { hasConflicts, runAudit } = require('../../../../bin/audit-ownership-escrow.js');

const util = {
    isNull: (v) => v === null || v === undefined,
    logError: () => {},
    throwError: (m) => { throw new Error(m); },
};

function okPool(queryResult) {
    return { getConnection: async () => ({ release: async () => {}, query: queryResult }) };
}

function makeDb(pool) {
    const db = new Database('127.0.0.1', 3306, 'audit_probe', 'audit', 'x',
        { config: { NETWORK: 'regtest', COIN: 'BTC' }, util });
    db.pool = pool;
    // A single failed acquire opens the breaker, so no path waits out the reconnect backoff.
    db.circuitThreshold = 1;
    return db;
}

describe('ownership escrow arming audit script @regression @tier2', function () {
    it('fails the run when an audit read errors instead of reporting zero conflicts', async function () {
        const db = makeDb(okPool(async () => { throw new Error('table missing'); }));
        const mirror = okPool(async () => []);
        await assert.rejects(runAudit(db, mirror, 'regtest', 'BTC'), /table missing/);
    });

    it('stops before any read when a database pool cannot hand out a connection', async function () {
        let reads = 0;
        const db = makeDb(okPool(async () => { reads++; return []; }));
        const mirror = { getConnection: async () => { throw new Error('pool failed to retrieve a connection'); } };
        await assert.rejects(runAudit(db, mirror, 'regtest', 'BTC'), /pool failed to retrieve a connection/);
        assert.strictEqual(reads, 0);
    });

    it('flags a run when any one of the four arming counts is above zero', function () {
        const zero = { ticks_with_several_live_offers: 0, ticks_with_multiple_pending_commitments: 0,
            non_owner_live_offers: 0, ambiguous_pending_commitments: 0 };
        assert.strictEqual(hasConflicts(zero), false);
        for (const key of Object.keys(zero))
            assert.strictEqual(hasConflicts(Object.assign({}, zero, { [key]: 1 })), true, key);
    });
});
