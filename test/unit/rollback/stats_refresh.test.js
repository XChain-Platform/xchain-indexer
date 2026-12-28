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
 *********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const { createMockIndexer } = require('../../fixtures/mocks');
const stats = require('../../../src/stats/engine.js');
const Rollback = require('../../../src/rollback/index.js');

const SCOPE = {
    firstActionIndex: 10,
    lastActionIndex: 20,
    unlandedAttestBatches: [],
    retractedPriceBatches: []
};

function makeRollback(order){
    const indexer = createMockIndexer();
    const db = indexer.indexerDb;
    db.suppressIndexIdCreation = false;
    db.getLatestBlockIndex = sinon.stub().resolves(105);
    db.collectStatsRange = sinon.stub().callsFake(async (from, to) => {
        order.push('collectStatsRange');
        return { fixture: { from, to } };
    });
    db.applyStatsRollback = sinon.stub().callsFake(async () => {
        order.push('applyStatsRollback');
        assert.strictEqual(db.suppressIndexIdCreation, true);
    });

    const rollback = new Rollback(indexer);
    rollback.readRollbackScope = sinon.stub().resolves(SCOPE);
    rollback.collectAffectedEntities = sinon.stub().callsFake(async () => {
        order.push('collectAffectedEntities');
        return { markets: [], addresses: {}, tickers: [] };
    });
    rollback.reverseCooldownMaturities = sinon.stub().resolves();
    rollback.deleteContractEmissions = sinon.stub().resolves();
    rollback.restoreInPlaceFlips = sinon.stub().resolves();
    rollback.purgeOrphanedTables = sinon.stub().callsFake(async () => order.push('purge'));
    rollback.recomputeAttestationValidatorStats = sinon.stub().resolves();
    rollback.refreshDerivedProjections = sinon.stub().callsFake(async () => order.push('refreshDerivedProjections'));
    rollback.stageHubRetractions = sinon.stub().callsFake(async () => {
        order.push('stageHubRetractions');
        return { retractionGeneration: 0, stagedRetractions: [] };
    });
    rollback.commitAndInvalidateCaches = sinon.stub().callsFake(async () => order.push('commit'));
    rollback.repagePriceMirrorAfterCommit = sinon.stub();
    rollback.deliverStagedRetractions = sinon.stub().resolves();
    rollback.logRollbackSummary = sinon.stub();
    return { rollback, db };
}

describe('rollback stats refresh @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('collects before the purge and applies after projections inside the transaction', async function(){
        const order = [];
        const { rollback, db } = makeRollback(order);

        await rollback.rollback(100);

        assert.deepStrictEqual(order, [
            'collectAffectedEntities',
            'collectStatsRange',
            'purge',
            'refreshDerivedProjections',
            'applyStatsRollback',
            'stageHubRetractions',
            'commit'
        ]);
        assert.deepStrictEqual(db.collectStatsRange.firstCall.args, [100, 105]);
        assert.deepStrictEqual(db.applyStatsRollback.firstCall.args, [{ fixture: { from: 100, to: 105 } }, 99]);
        assert.strictEqual(db.suppressIndexIdCreation, false);
    });

    it('passes the rollback height to the affected-entity collector', async function(){
        const order = [];
        const { rollback } = makeRollback(order);

        await rollback.rollback(100);

        // The collector reads the ISSUE replay gate at this height; a missing height
        // reads the gate as inactive and silently keeps the legacy query.
        assert.deepStrictEqual(rollback.collectAffectedEntities.firstCall.args, [SCOPE.firstActionIndex, 100]);
    });

    it('restores index id creation suppression after a stats apply throws', async function(){
        const order = [];
        const { rollback, db } = makeRollback(order);
        db.applyStatsRollback.rejects(Object.assign(new Error('deadlock'), { errno: 1213 }));

        await assert.rejects(
            rollback.applyStatsAfterRollback({ fixture: [] }, 99),
            /deadlock/
        );

        assert.strictEqual(db.suppressIndexIdCreation, false);
    });

    it('rolls back the transaction when stats apply reports a deadlock', async function(){
        const order = [];
        const { rollback, db } = makeRollback(order);
        db.applyStatsRollback.rejects(Object.assign(new Error('deadlock'), { errno: 1213 }));

        await assert.rejects(rollback.rollback(100), /deadlock/);

        assert.strictEqual(db.rollbackTransaction.calledOnce, true);
        assert.strictEqual(order.includes('stageHubRetractions'), false);
        assert.strictEqual(order.includes('commit'), false);
        assert.strictEqual(db.suppressIndexIdCreation, false);
    });

    it('commits when the stats engine resets a failed family', async function(){
        const order = [];
        const { rollback, db } = makeRollback(order);
        db.doQueryStrict = sinon.stub().resolves([]);
        db.applyStatsRollback.callsFake(async function(collected, toBlock){
            order.push('applyStatsRollback');
            assert.strictEqual(db.suppressIndexIdCreation, true);
            await stats.applyRollback(db, collected, toBlock, {
                families: [{
                    name: 'fixture',
                    scopes: ['fixture'],
                    apply: async () => { throw new Error('family failed'); }
                }],
                log: sinon.stub()
            });
        });

        await rollback.rollback(100);

        assert.ok(order.includes('commit'));
        assert.ok(order.indexOf('applyStatsRollback') < order.indexOf('commit'));
        assert.strictEqual(db.rollbackTransaction.called, false);
        assert.strictEqual(db.suppressIndexIdCreation, false);
    });
});
