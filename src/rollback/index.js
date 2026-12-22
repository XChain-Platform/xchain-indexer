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
 * XChain Indexer - Rollback Class
 *
 * This file handles processing rollbacks and updating the database.
 *
 * The class below holds the reorg driver: construction, the table lists, the
 * top-level rollback() and the transaction that orders every step. The steps
 * themselves are method groups in the files beside this one, installed onto
 * Rollback.prototype at the bottom in the order rollback() reaches them, so every
 * call site stays this.<method>(). The statements those steps run live under
 * src/db/rollback/, one file per group, and are called with the db handle.
 *
 ********************************************************************/

const ProviderRegistry = require('../attestation/provider_registry.js');
const lifecycle = require('../hub/table_lifecycle.js');
const { getLogger } = require('../observability/index.js');
const { REORG_ROLLBACK_REASON } = require('../XChainIndexer/stall_health.js');

const readPhaseMethods         = require('./read_phase.js');
const cooldownMaturityMethods   = require('./cooldown_maturities.js');
const inPlaceFlipMethods        = require('./in_place_flips.js');
const batchHeadMethods          = require('./batch_heads.js');
const rederiveMethods           = require('./rederive.js');
const purgeMethods              = require('./purge.js');
const sweepMethods              = require('./sweeps.js');
const attestationStatsMethods   = require('./attestation_stats.js');
const statsRefreshMethods       = require('./stats_refresh.js');
const commitMethods             = require('./commit.js');

class Rollback {

    // Handle constructing a class instance
    constructor(indexer){
        // Keep a reference to the indexer so the rollback can surface its in-progress
        // state (stallReason) on the /health payload for the reorg window (#1812).
        this.indexer   = indexer;

        // Parse in indexer configuration
        this.config    = indexer.config;

        // Same effective provider map actions/attest/index.js builds (DEFAULTS overlaid with
        // config.ATTESTATION.PROVIDERS), so the reorg recompute of missed_count resolves
        // the identical provider stake floor the live expiry path did.
        this.providerRegistry = new ProviderRegistry(this.config);

        // Setup alias to the indexer database connection
        this.decoderDb = indexer.decoderDb;
        this.indexerDb = indexer.indexerDb;

        // Pool-direct view for the pre-transaction read phase (REORG-1). getConnection() adopts any
        // open transactionConnection, so before this rollback opens its own transaction the read-phase
        // queries would otherwise run on whatever foreign transaction happens to be open (e.g. a public
        // feequote dry-run, which always rolls back), silently discarding/dirtying them. The view's
        // doQuery/doQueryStrict draw an independent pooled connection that never adopts a transaction.
        // The rollback's own transaction still uses this.indexerDb (transactionConnection). apiView may
        // be absent on a minimal mock (or indexerDb itself absent in a static drift-guard analyzer), so
        // fall back to the raw db. That fallback is a test affordance and not a production path; the
        // rationale, and why it must never spread to a federation read, is stated in full at the
        // indexerReorgView guard in XChainIndexer.js.
        this.indexerView = (this.indexerDb && typeof this.indexerDb.apiView === 'function') ? this.indexerDb.apiView() : this.indexerDb;

        // Inherit the indexer's utility methods and configuration, but own the mutable
        // address/ticker lists. Fee-quote dry runs dispatch through indexer.util and call
        // resetLists before every action. That reset can land between any two awaits in the
        // rollback entity loop, so sharing these lists could discard entities collected from
        // earlier tables or leak the quoted action's entities into the rollback recompute.
        this.util      = Object.create(indexer.util);
        this.util.resetLists();

        // Setup alias to the hub client (used to retract price rows + cross_chain_calls
        // relay rows seeded from rolled-back PRICE / XCALL actions on the cross-chain hub)
        this.hubClient = indexer.hubClient;

        // No alias to the durable hub-push queue: XChainIndexer creates it after Rollback, so a
        // copy taken here is always null. deliverStagedRetractions reads it from the indexer at use.

        // Deliberately NO alias to indexer.protocolChanges. That registry answers
        // isEnabled(name, block_index) against a LOCAL height, and during an unwind there is no
        // single unambiguous height to hand it: the rolled-back tip, the target block and the
        // block a restored row was earned in all differ. A handle here is therefore a footgun,
        // not a convenience, so it is left off the surface rather than left present-and-unread.
        // Rollback's flag-day gates instead take an explicit height at each call site: the attestation
        // recompute (attestation_stats.js capabilitySnapshotForBlock) uses the request's DECLARED block,
        // as responsible_set.js does; purge.js and db/rollback/batch_heads.js use the rollback's target block.

        this.initRollbackTableLists();

    }

    // Generic rollback table lists, generated from the table-lifecycle
    // registry (src/hub/table_lifecycle.js): dataTables are deleted by
    // action_index, blockTables by block_index, indexTables are the two
    // wire-^<id> consensus lookups deleted by their own block_index. Per-
    // table rationale (why a table is generic vs recomputed vs bespoke vs
    // exempt) lives with its registry entry; classify NEW tables there,
    // not here. The bespoke restores/sweeps in rollback() below stay
    // hand-written and run in their required order around these loops.
    initRollbackTableLists(){
        let rollbackLists = lifecycle.rollbackTables();
        this.blockTables  = rollbackLists.blockTables;
        this.dataTables   = rollbackLists.dataTables;
        this.indexTables  = rollbackLists.indexTables;

        // NOTE: index_addresses and index_tickers ARE rolled back (block-scoped delete at
        // the end of rollback(), keyed by index_*.block_index). Once an address/ticker can
        // be referenced on the wire as ^<id>, its index id is consensus-relevant: a ^<id>
        // is stored verbatim into a *_id column and resolved to a canonical string at
        // block-hash time, so the same ^<id> must name the same entity on every node. Their
        // ids are now assigned by an explicit dense counter (db.getNextAddressId /
        // getNextTickerId), never lazily by AUTO_INCREMENT, so deleting the ids first seen
        // in orphaned blocks and reapplying the canonical chain reproduces them identically.
        //
        // The OTHER index_* lookup tables (index_statuses, index_actions, index_coins,
        // index_fiats, ...) remain intentionally NOT rolled back: none of them can be named
        // by a wire ^<id>, and the block hashes resolve their ids to canonical strings
        // before hashing (see db.getBlockHashes / BLOCK_HASH_VERSION), so a row first seen
        // in a later-orphaned block survives the reorg harmlessly. Do not reintroduce a raw
        // lookup id from one of those tables into any hashed projection, and do not add a new
        // ^<id>-style wire reference for one without also rolling its table back here.
    }

    // Handle rolling back data to a specific block
    async rollback(block_index){
        this.assertAboveGenesis(block_index);

        // Start tracking time of rollback
        var rollbackTimer = this.util.startTimer();
        const rollbackStartedAt = Date.now();

        // Surface the in-progress rollback on /health for the whole reorg window, so a
        // hung or looping rollback is not misreported as last-known-good (a frozen
        // lastIndexedBlock with stallReason:null). Cleared after commit, and on the
        // failure path below (#1812).
        this.markRollbackStall(rollbackStartedAt);

        // Notify user of start of rollback
        getLogger().info('Starting rollback to block ' + block_index + '...');

        // Reset the address/tickers/transactions lists
        this.util.resetLists();

        let scope                 = await this.readRollbackScope(block_index);
        let firstActionIndex      = scope.firstActionIndex;
        let lastActionIndex       = scope.lastActionIndex;

        // collectAffectedEntities returns this rollback's private address/ticker lists. A
        // concurrent fee-quote dry run uses indexer.util, so it cannot reset or refill them at
        // any await in the entity loop.
        let { markets, addresses, tickers } = await this.collectAffectedEntities(firstActionIndex, block_index);
        let collectedStats = await this.collectStatsScope(block_index);

        // The push-generation fence and the durable retraction rows the transaction stages
        // (stageHubRetractions carries the reasoning for both), read after the commit by the
        // live delivery and the completion summary.
        let staged = await this.runRollbackTransaction(block_index, scope, markets, addresses, tickers, collectedStats);

        await this.deliverStagedRetractions(firstActionIndex, staged.retractionGeneration, staged.stagedRetractions);

        this.logRollbackSummary(block_index, firstActionIndex, lastActionIndex, staged.stagedRetractions, rollbackStartedAt);

        // Log the rollback time
        this.util.logTimer(rollbackTimer, 'Rollback Done');
    }

    // The atomic part of the reorg: every delete, reset and re-derive, plus the hub
    // retractions written ahead of the commit so they survive a crash. A throw anywhere
    // inside ends the poll pass and the process: runBlockLoop rides out only flag-free
    // failures before rollback or replay writes start. The restarted indexer re-detects the reorg and retries.
    async runRollbackTransaction(block_index, scope, markets, addresses, tickers, collectedStats){
        this.sweepStats = [];
        // Begin a transaction; all deletes and recalculations are atomic
        await this.indexerDb.beginTransaction();
        // Fence every write to this transaction's epoch, as the block loop does: a sibling of a
        // fanned-out step (updateMarkets, updateTokenInfo) that outlives the teardown in the catch
        // below then carries a stale epoch and is refused instead of landing in autocommit.
        let txEpoch = this.indexerDb.currentTxEpoch();
        try {
            return await this.indexerDb.runInTxEpoch(txEpoch,
                () => this.applyRollbackWrites(block_index, scope, markets, addresses, tickers, collectedStats));
        } catch(e) {
            // Roll back so the DB is left untouched rather than in a partial rollback state.
            // A rollback that throws too is logged here, so it never replaces `e`.
            try {
                await this.indexerDb.rollbackTransaction();
            } catch(rollbackErr) {
                getLogger().error('Reorg rollback to block ' + block_index + ' failed while unwinding after: ' +
                    ((e && e.message) || e) + '; rollback error: ' + ((rollbackErr && rollbackErr.message) || rollbackErr));
            }
            // Clear the reorg marker and its deadline fields on failure too so they can't stick;
            // the next pass after the required restart re-detects the reorg and retries.
            this.clearRollbackStall();
            throw e;
        }
    }

    // Raise the rollback's stall marker with its own window. applyPendingReorgs runs before
    // beginPollPass, so the previous pass's future-wait deadlines are still set here and
    // would read this rollback as a healthy future-block wait; the rollback owns the window
    // instead. A retried entry keeps the first start so a looping rollback still ages.
    markRollbackStall(startedAt){
        const indexer = this.indexer;
        if(!indexer) return;
        if(indexer.stallReason !== REORG_ROLLBACK_REASON || !Number.isFinite(indexer.rollbackStartedAt))
            indexer.rollbackStartedAt = startedAt;
        indexer.stallReason        = REORG_ROLLBACK_REASON;
        indexer.stallClearsAt      = null;
        indexer.futureWaitClearsAt = null;
    }

    clearRollbackStall(){
        if(!this.indexer) return;
        this.indexer.stallReason        = null;
        this.indexer.stallClearsAt      = null;
        this.indexer.futureWaitClearsAt = null;
        this.indexer.rollbackStartedAt  = null;
    }

    // The writes of the reorg transaction, in order, ending with the commit. Returns the
    // staged hub retractions for the post-commit delivery.
    async applyRollbackWrites(block_index, scope, markets, addresses, tickers, collectedStats){
        let { firstActionIndex, lastActionIndex, unlandedAttestBatches, retractedPriceBatches } = scope;
        // Reverse any cooldown maturities orphaned by this reorg. Runs UNCONDITIONALLY (outside
        // the firstActionIndex guard) and BEFORE the generic deletes: the legacy (pre-flag-day)
        // maturity path writes the refund credit + 'completed' flip against a SURVIVING unstake
        // row and mints NO actions row in the maturity block, so a reorg over an action-empty
        // range leaves firstActionIndex null and would otherwise skip the reversal entirely,
        // stranding the refund and forking the ledger vs a from-genesis replay. Keyed entirely
        // on block_index / cooldown_end_block, so it is a no-op when nothing matured. Seeds the
        // affected source addresses/ticks into the util lists captured above so the unconditional
        // updateBalances/updateTokens below recompute them.
        await this.reverseCooldownMaturities(block_index);

        if(firstActionIndex !== null){
            await this.deleteContractEmissions(firstActionIndex);
        }

        await this.restoreInPlaceFlips(block_index, firstActionIndex);

        await this.purgeOrphanedTables(block_index, firstActionIndex, markets);

        // Re-derive attest_validator_stats for the orphaned range. This is
        // a monotone aggregate (fulfilled/missed/slashed counters per
        // validator/provider) with no action_index or block FK, so neither
        // generic delete loop above can touch it. A blanket delete would also
        // drop increments earned in surviving blocks. Instead we drop only the
        // rows whose most-recent touch is in the orphaned range and rebuild them
        // from the surviving signatures + expired-request records, matching what
        // a from-genesis replay to block_index-1 would produce.
        await this.recomputeAttestationValidatorStats(block_index);

        await this.refreshDerivedProjections(block_index, addresses, tickers, markets);

        await this.applyStatsAfterRollback(collectedStats, block_index - 1);

        let staged = await this.stageHubRetractions(firstActionIndex, lastActionIndex, unlandedAttestBatches,
            retractedPriceBatches);

        await this.commitAndInvalidateCaches();

        // Only a committed purge owes the mirror its price rows back.
        this.repagePriceMirrorAfterCommit();

        return staged;
    }

    // Undo the flips the orphaned blocks wrote IN PLACE on a row that SURVIVES the reorg.
    // Each reset states its own fork risk. The block-keyed resets run UNCONDITIONALLY:
    // a block pass can write their stamps in a block that mints no actions row (the BET
    // deadline latch stamps bet_feeds.closed_block, the DELEGATE v1 materialization
    // journals a key rotation, a rollcall eviction stamps delegations), and an orphaned
    // range made only of such blocks leaves firstActionIndex null. Skipping them there
    // left the surviving rows flipped, so a rolled-back node rejected a wager on a feed a
    // fresh node held open. Every one keys on a stamp at or above block_index, which only
    // an orphaned block can have written, so each is a no-op when nothing was flipped.
    // The resets after the guard key on the orphaned action range itself: the archive and
    // attest head restores, the action-scoped purge, the icon sweep and the three re-derives
    // read rows only an orphaned action writes, so without one they have nothing to undo.
    async restoreInPlaceFlips(block_index, firstActionIndex){
        await this.resetOrphanedAttestRequests(block_index);

        await this.resetOrphanedXcallRequests(block_index);

        await this.reopenOrphanedPolls(block_index);

        await this.resetOrphanedBetFlips(block_index);

        await this.resetOrphanedPollCallbacks(block_index);

        await this.clearOrphanedDeactivations(block_index);

        await this.restoreContractSlashAmounts(block_index);

        await this.restoreDelegationRotations(block_index);

        await this.restoreCapabilitySlashAmounts(block_index);

        // The anchor reward reconcile-restore (restoreReconciledAnchorRewards) and the
        // cooldown-maturity reversal (reverseCooldownMaturities) are block-keyed too and run
        // unconditionally from purgeOrphanedTables and the top of the transaction.

        if(firstActionIndex !== null){

            await this.resetOrphanedArchiveHeads(block_index, firstActionIndex);

            await this.restoreStampedAttestHeads(firstActionIndex);

            await this.purgeActionScopedTables(firstActionIndex);

            await this.sweepOrphanedIcons();

            await this.rederiveTokenEscrow();

            await this.rederiveTokenBridged();

            await this.rederiveCoinpayMatchStatus();
        }
    }

    // Remove what the orphaned blocks left behind, in the order the deletes require:
    // the restores above read rows these statements drop, the index-id lookups go after
    // every row that references them, and the sweeps go after the rows they check for.
    async purgeOrphanedTables(block_index, firstActionIndex, markets){
        await this.restoreReconciledAnchorRewards(block_index);

        await this.repairRollcallEvictions(block_index);

        await this.unwindRollcallEpochs(block_index);

        await this.purgeBlockScopedTables(block_index);

        await this.purgeDerivedRewards(block_index);

        await this.purgeIndexLookups(block_index);

        await this.rearmRecoveryRewards(block_index);

        await this.sweepDanglingIndexReferences();

        await this.sweepOrphanedMarketPairs(markets);

        await this.purgeOrphanedPriceSnapshots(block_index);

        await this.purgeOrphanedOraclePrices(firstActionIndex);

        await this.purgeCrossChainMirrors(firstActionIndex);
    }

    // Genesis floor: the genesis block carries the bootstrapped Counterparty/Dogeparty
    // name ownership and is the consensus base of the ledger. A reorg can never legitimately
    // reach it, so refuse to roll back to or below it rather than destroy that state. Throwing
    // here (before any DB work) surfaces the attempt to the operator instead of silently
    // unwinding genesis. GENESIS_BLOCK = 0 (disabled) leaves normal rollback unaffected.
    assertAboveGenesis(block_index){
        let genesisBlock = this.config['GENESIS_BLOCK'];
        if(genesisBlock && Number(block_index) <= Number(genesisBlock)){
            let msg = 'Rollback to block ' + block_index + ' refused: at/below GENESIS_BLOCK ' + genesisBlock + ' (would destroy the bootstrapped genesis ledger)';
            getLogger().error(msg);
            throw new Error(msg);
        }
    }
}

// The step groups, in the order rollback() reaches them. A later group never redefines an
// earlier group's method: every name is defined exactly once across the files.
Object.assign(Rollback.prototype, readPhaseMethods, cooldownMaturityMethods, inPlaceFlipMethods,
              batchHeadMethods, rederiveMethods, purgeMethods, sweepMethods, attestationStatsMethods,
              statsRefreshMethods, commitMethods);

module.exports = Rollback;

if(require.main === module){
    const assert = require('node:assert/strict');
    const test = require('node:test');

    test('clearing a rollback drops every inherited stall deadline', function () {
        const indexer = {
            stallReason: REORG_ROLLBACK_REASON,
            stallClearsAt: 200,
            futureWaitClearsAt: { block: 10, at: 200 },
            rollbackStartedAt: 100
        };
        Rollback.prototype.clearRollbackStall.call({ indexer });
        assert.deepStrictEqual(indexer, {
            stallReason: null,
            stallClearsAt: null,
            futureWaitClearsAt: null,
            rollbackStartedAt: null
        });
    });
}
