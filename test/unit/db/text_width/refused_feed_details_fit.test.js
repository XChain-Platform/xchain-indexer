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
 * test/unit/db/text_width/refused_feed_details_fit.test.js
 *
 * A refused BET feed records the DETAILS it carried, and an envelope carrier can deliver
 * DETAILS far past bet_feeds.details (TEXT). The strict session refuses that bind inside
 * the block transaction, so such a row stores no DETAILS; every value that fits is stored
 * exactly as before.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');

const { getTestConfig } = require('../../../fixtures/config');
const Utility           = require('../../../../src/utility');
const Database          = require('../../../../src/db');
const { checkStatement } = require('../../security_patterns/helpers/strict_binder.js');

function strictFeedDb(){
    const db = new Database('127.0.0.1', 3306, 'xchain_btc_regtest', 'u', 'p', { config: getTestConfig(), util: new Utility() });
    const writes = [];
    db.doQuery = async (sql, args) => {
        checkStatement(sql, args);
        if(/^\s*SELECT\s+id\s+FROM\s+index_/i.test(sql)) return [{ id: 1 }];
        if(/^\s*SELECT/i.test(sql)) return [];
        if(/INSERT INTO bet_feeds/i.test(sql)) writes.push(args);
        return { affectedRows: 1, insertId: 1 };
    };
    return { db, writes };
}

function feed(status, details){
    return { ACTION_INDEX: 7, STATUS: status, FEED_STATUS: 'open', TICK: 'TEST', LABEL: 'l', OUTCOMES: 'a,b',
             FEE: '1', DEADLINE: 10, REFUND_WINDOW: 5, EXPIRE_AT: 20, MIN_AMOUNT: '1', DETAILS: details, MEMO: '' };
}

// bet_feeds INSERT binds DETAILS eleventh.
const DETAILS_ARG = 10;

describe('refused BET feed DETAILS fit bet_feeds.details @regression @tier1', function(){
    it('stores no DETAILS when a refused feed carries more than TEXT holds', async function(){
        const { db, writes } = strictFeedDb();
        await db.createBetFeed(feed('invalid: DETAILS (format)', 'B'.repeat(70000)));
        assert.strictEqual(writes.length, 1);
        assert.strictEqual(writes[0][DETAILS_ARG], null);
    });

    it('stores DETAILS that fit unchanged, refused or valid', async function(){
        for(const status of ['invalid: DETAILS (format)', 'valid']){
            const { db, writes } = strictFeedDb();
            const details = 'e30=' + 'A'.repeat(65000);
            await db.createBetFeed(feed(status, details));
            assert.strictEqual(writes[0][DETAILS_ARG], details, status);
        }
    });
});
