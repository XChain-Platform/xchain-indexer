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
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon  = require('sinon');

const { makeDb } = require('./db_queries.test/helpers/db_stub');

const EMOJI = 'a😀';

function collationQuery(){
    return sinon.spy(async function(query, args){
        for(let a of (args || [])){
            if(typeof a === 'string' && /[\u{10000}-\u{10FFFF}]/u.test(a)){
                let err = new Error('Illegal mix of collations');
                err.errno = 1267;
                throw err;
            }
        }
        return [];
    });
}

function strictDb(){
    const db = makeDb();
    db.doQuery       = collationQuery();
    db.doQueryStrict = collationQuery();
    return db;
}

afterEach(function () {
    sinon.restore();
});

describe('utf8mb3 read RPC lookups answer empty for supplementary text @regression @tier1', function () {
    describe('applied policy snapshot', function(){
        it('binds representable policy keys and returns no snapshot for the empty control', async function () {
            const db = strictDb();
            assert.strictEqual(await db.getAppliedPolicySnapshot('BTC', 'abc'), null);
            sinon.assert.calledOnce(db.doQuery);
        });

        for(const [key, origin, tick] of [
            ['tick', 'BTC', EMOJI],
            ['origin', EMOJI, 'abc']
        ]){
            it('answers no snapshot for a supplementary ' + key + ' without querying', async function () {
                const db = strictDb();
                assert.strictEqual(await db.getAppliedPolicySnapshot(origin, tick), null);
                sinon.assert.notCalled(db.doQuery);
                sinon.assert.notCalled(db.doQueryStrict);
            });
        }
    });
});
