// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

/*
 * The price landing defer log: a wait with a future clear time logs once per block, and
 * any other landing defer warns on every attempt.
 */

'use strict';

const assert = require('assert');
const sinon  = require('sinon');

const priceBarriers = require('../../../src/XChainIndexer/price_barriers.js');
const { getLogger } = require('../../../src/observability/index.js');

const B = 4906100;
const NOW = 1791137000;
const T = NOW + 7200;

describe('price landing defer log @regression @tier1', function () {

    afterEach(function () {
        sinon.restore();
    });

    it('logs one INFO line per future-stamped block and keeps the WARN on every other defer', function () {
        const logger = getLogger();
        const info = sinon.stub(logger, 'info');
        const warn = sinon.stub(logger, 'warn');
        const ix = Object.assign({}, priceBarriers);
        ix.stallClearsAt = (T + 1) * 1000;
        for (let i = 0; i < 3; i++) ix.logLandingDefer(B, T, new Error('wait'), NOW * 1000);
        assert.strictEqual(info.callCount, 1);
        assert.strictEqual(warn.callCount, 0);
        assert.strictEqual(info.firstCall.args[0],
            'Block 4906100 is stamped 7200s ahead of wall clock; its price landing wait clears at ' +
            new Date((T + 1) * 1000).toISOString());
        ix.logLandingDefer(B + 1, T, new Error('wait'), NOW * 1000);
        assert.strictEqual(info.callCount, 2);
        ix.stallClearsAt = null;
        ix.logLandingDefer(B + 2, T, new Error('wait'), NOW * 1000);
        ix.logLandingDefer(B + 2, T, new Error('wait'), NOW * 1000);
        assert.strictEqual(warn.callCount, 2);
    });
});
