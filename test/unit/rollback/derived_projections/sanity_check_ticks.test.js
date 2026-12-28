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
 **********************************************************************/

'use strict';

const assert = require('assert');
const sinon = require('sinon');

const commit = require('../../../../src/rollback/commit.js');

function projectionDb(){
    return {
        suppressIndexIdCreation: false,
        updateBalances: sinon.stub().resolves(),
        updateTokens: sinon.stub().resolves(),
        updateMarkets: sinon.stub().resolves(),
        sanityCheck: sinon.stub().resolves(),
        sanityCheckTicks: sinon.stub().resolves(),
    };
}

afterEach(function () {
    sinon.restore();
});

describe('rollback projection sanity-check tick coverage @regression @tier1', function () {
    it('checks the tick names captured before action rows were purged', async function () {
        const indexerDb = projectionDb();
        await commit.refreshDerivedProjections.call(
            { indexerDb }, 80, { source: ['TEST'] }, ['TEST', 'GAS'], []);
        sinon.assert.calledOnceWithExactly(indexerDb.sanityCheckTicks, ['TEST', 'GAS']);
        sinon.assert.notCalled(indexerDb.sanityCheck);
        assert.strictEqual(indexerDb.suppressIndexIdCreation, false);
    });

    it('propagates an imbalance and always restores index-id creation', async function () {
        const indexerDb = projectionDb();
        indexerDb.sanityCheckTicks.rejects(new Error('SanityError: injected imbalance'));
        await assert.rejects(() => commit.refreshDerivedProjections.call(
            { indexerDb }, 80, {}, ['TEST'], []), /SanityError: injected imbalance/);
        sinon.assert.notCalled(indexerDb.sanityCheck);
        assert.strictEqual(indexerDb.suppressIndexIdCreation, false);
    });
});
