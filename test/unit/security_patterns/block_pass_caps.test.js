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
 * test/unit/security_patterns/block_pass_caps.test.js
 *
 * Every per-block pass does a bounded amount of work however many rows fall due, or one
 * cheap flood of due rows runs a block past the watchdog on every node. Every awaited call is
 * cataloged from the block loop regardless of receiver or method spelling. Utility passes run
 * over real Database methods at two due-row counts; direct module and database passes must be
 * classified explicitly so a new one cannot disappear from the measurement.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');

const { enumeratePasses, measurePass } = require('./helpers/pass_world.js');

const SMALL = 8000;
const LARGE = 16000;
const BUDGET = 60000;

// Passes whose work still grows with the due set, each with its reason. Capping one changes
// which actions complete in a block, so it ships behind a new activation gate.
const UNCAPPED = {
    processExpirations:   'COINPAY obligation expiry still needs an activated per-block cap',
    processCancellations: 'cancelled-dispenser closes need an activated per-block cap',
    processVoteFinalizations: 'callback-free results deliberately finalize in their decision block for voting liveness',
    processCooldownCompletions: 'deferred: matured contract unstakes need a gated per-block budget',
    processContractDelegationMaterializations: 'deferred: matured DELEGATE v1 rotations need a gated per-block budget',
};

// Passes this measure cannot drive with generic rows, each with its reason.
const UNMEASURED = {
    processCrossChainSettlements: 'reads the mirrored match set through the hub mirror database, not the indexer one',
    processAttestationResponses:  'reads mirrored responses through the hub mirror database, not the indexer one',
    processMarketUpdates: 'bounded by markets touched by the current block transaction registry',
};

// These awaited calls do not dispatch a Utility registry member. Each reason states the
// boundary that must gain a dedicated measurement before this entry can be removed.
const DIRECT = {
    'this.runOpeningPasses': 'orchestrates the opening registry step',
    'this.runSettlementPasses': 'orchestrates the settlement registry step',
    'this.runCrossChainPasses': 'orchestrates the cross-chain registry step',
    'this.runRewardPasses': 'orchestrates the reward registry step',
    'this.runClosingPasses': 'orchestrates the closing registry step',
    'this.finalizeBlock': 'orchestrates final block writes',
    'this.genesis.inject': 'runs only at the configured genesis block',
    'ownershipEscrow.reconcileOwnershipEscrowAtActivation': 'runs only at the ownership escrow holder activation block',
    'this.actions.processTransaction': 'bounded by source-chain block transactions',
    'listShareSettle.processListSharePass': 'needs a list-share row generator',
    'bridgeSettle.processBridgeSettlePass': 'needs mirrored bridge proofs',
    'anchorRewardDerive.deriveAnchorRewards': 'needs mirrored reward attestations',
    'rollcallClose.closeRollcallEpochs': 'needs an epoch proof fixture',
    'this.indexerDb.applyPendingRewardsDueAtBlock': 'needs staged recovery rewards',
    'this.indexerDb.refreshTokenSuppliesForBlock': 'bounded by block-touched token registry',
    'this.indexerDb.refreshStatsForBlock': 'bounded by block-touched stats families, the source block and time-boxed backfill batches',
    'this.indexerDb.createBlock': 'one block row and three hash families',
    'this.indexerDb.sanityCheck': 'needs the full ledger table family',
    'stateCommitment.computeAndStoreRoots': 'needs the state commitment table family',
};

describe('security pattern: every per-block pass is capped @regression @tier1', function(){
    this.timeout(300000);
    let catalog = []; let passes = []; let threw = [];

    before(async function(){ ({ catalog, passes, threw } = await enumeratePasses()); });

    it('reads the per-block passes from the block loop itself', function(){
        assert.deepStrictEqual(threw, [], 'a pass step stopped early, so later passes went unlisted');
        const unclassified = catalog.filter((name) => !name.startsWith('this.util.') && !DIRECT[name]);
        assert.deepStrictEqual(unclassified, [], 'direct block passes need a measurement or classification');
        for(const name of [...Object.keys(UNCAPPED), ...Object.keys(UNMEASURED)])
            assert.ok(passes.includes(name), name + ' is still a pass; drop its entry once it is not');
        assert.ok(passes.length >= 10, 'utility passes enumerated: ' + passes.length);
    });

    it('does the same work at two due-row counts for every pass', async function(){
        const grows = []; const silent = []; const failed = []; const stale = [];
        for(const pass of passes){
            if(UNMEASURED[pass]) continue;
            const small = await measurePass(pass, SMALL, BUDGET);
            const large = await measurePass(pass, LARGE, BUDGET);
            if(small.work === 0 && large.work === 0){ silent.push(pass + (small.error ? ': ' + small.error : '')); continue; }
            // A pass that stops early does a small fixed amount of work and would read as capped.
            if(small.error || large.error) failed.push(pass + ': ' + (small.error || large.error));
            const grew = large.exceeded || large.work > small.work;
            if(grew && !UNCAPPED[pass]) grows.push(pass + ' ' + small.work + ' -> ' + (large.exceeded ? '>' + BUDGET : large.work));
            if(!grew && UNCAPPED[pass]) stale.push(pass);
        }
        assert.deepStrictEqual(silent, [], 'a pass that does no work here is not measured');
        assert.deepStrictEqual(failed, [], 'a pass stopped on an error before its work was measured');
        assert.deepStrictEqual(grows, [], 'per-block work grows with the due set');
        assert.deepStrictEqual(stale, [], 'capped now; drop its UNCAPPED entry');
    });
});
