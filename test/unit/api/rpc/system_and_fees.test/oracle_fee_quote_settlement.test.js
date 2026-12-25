/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 * oraclefeequote answers with the network's settlement price check, run by
 * the real utility over price rows. A dispenser that owes no oracle fee is
 * still refused on a stale price, and a price with no validator price to
 * pair with is refused even though the fee itself can be valued.
 */

'use strict';

const assert = require('assert');

const Utility = require('../../../../../src/utility.js');
const { buildFeesRpc } = require('../../../../../src/api/rpc/fees.js');

const NOW = 1800000000;
const DAY = 86400;

// Price rows filtered by time the way the reads filter them.
function priceStore(oracleRows, validatorRows){
    const within = (at, start, end) => at >= start && at <= end;
    return {
        getOraclePrice: async (address, coin, tick, fiat, time) => oracleRows
            .filter(row => row.effectiveAt <= time)
            .sort((a, b) => b.effectiveAt - a.effectiveAt)[0] || null,
        getOraclePricesInTimeRange: async (address, coin, tick, fiat, start, end) =>
            oracleRows.filter(row => within(row.effectiveAt, start, end)),
        getPricesInTimeRange: async (pair, start, end) =>
            validatorRows.filter(row => within(row.timestamp, start, end))
                .sort((a, b) => b.timestamp - a.timestamp),
    };
}

function quote(oracleRows, validatorRows){
    const util = new Utility();
    const indexer = { util, config: util.config, hubDb: priceStore(oracleRows, validatorRows) };
    indexer.indexerDb = { apiView: () => ({ indexer }) };
    return buildFeesRpc({ indexer }).oraclefeequote({
        oracleAddress: 'D1', giveCoin: 'BTC', giveTick: 'T', fiatCode: 'USD',
        getCoin: 'BTC', giveEscrow: '1000', blockTime: NOW,
    });
}

const oracleRow = (age, fee) => ({ effectiveAt: NOW - age, value: '0.05', price: '0.05', fee });
const validatorRow = age => ({ timestamp: NOW - age, price: '50000' });

describe('oraclefeequote settlement price check @regression @tier1', function () {
    it('refuses a stale oracle price when no oracle fee is owed', async function () {
        const answer = await quote([oracleRow(DAY + 1, '0')], [validatorRow(DAY + 1), validatorRow(5)]);
        assert.deepStrictEqual(answer,
            { valid: false, error: 'invalid: ORACLE_ADDRESS (stale oracle price)' });
    });

    it('answers with the pairing refusal when no validator price pairs with the oracle price', async function () {
        const answer = await quote([oracleRow(3600, '0.01')], [validatorRow(5)]);
        assert.deepStrictEqual(answer,
            { valid: false, error: 'invalid: ORACLE_ADDRESS (no validator price pairs with the oracle price)' });
    });
});
