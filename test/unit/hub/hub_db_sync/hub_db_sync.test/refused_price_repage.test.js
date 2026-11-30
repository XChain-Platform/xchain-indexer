// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const HubDbSync = require('../../../../../src/hub/hub_db_sync.js');
const Rollback = require('../../../../../src/rollback/index.js');
const sweepSql = require('../../../../../src/db/rollback/sweeps.js');
const { HUB_SCHEMA_VERSION } = require('../../../../../src/hub/hub_schema_version');
const { createMockIndexer } = require('../../../../fixtures/mocks');
const { FIXTURES, makeSync, ready } = require('../reconnect_repage/helpers/fake_mirror.js');

// A mirror whose own rollback generation is 6, so a price_snapshots fence at 6 is refused.
// Its re-page marks are the real ones (markRepageOwed / repageOwedSeq / settleRepageOwed).
function makeRefusingSync() {
    const doQuery = sinon.stub().callsFake(async () => []);
    const sync = new HubDbSync({ doQuery }, { hubUrl: 'http://hub.test', coin: 'BTC',
        getOwnRollbackGeneration: async () => 6 });
    sync._bootstrapDrained = true;
    return sync;
}

// A bootstrapTable stand-in that, like the real one, settles only the mark its drain
// opened under. Each drain waits until the test releases it.
function holdPriceDrains(sync) {
    const holds = [];
    sync.bootstrapTable = sinon.spy(async table => {
        const drain = { table, repageSeq: sync.repageOwedSeq(table), fullTable: true };
        await new Promise(resolve => holds.push(resolve));
        sync.settleRepageOwed(drain);
        return 9;
    });
    return holds;
}

const REFUSED = { table: 'price_snapshots', source_chain: 'BTC', from_action_index: 10, retraction_generation: 6 };
const RANGE = { from: 10, gen: 6 };
const turn = () => new Promise(resolve => setImmediate(resolve));

// Release every held drain, including drains started by earlier releases.
async function releaseAll(holds) {
    for (let i = 0; i < 20; i++) {
        while (holds.length > 0) holds.shift()();
        await turn();
    }
}

function makePriceRollback(sync) {
    const indexer = createMockIndexer();
    indexer.hubDbSync = sync;
    const rollback = new Rollback(indexer);
    rollback.config = Object.assign({}, rollback.config, { COIN: 'BTC' });
    for (const step of ['reverseCooldownMaturities', 'restoreInPlaceFlips', 'recomputeAttestationValidatorStats',
        'refreshDerivedProjections']) {
        rollback[step] = async () => {};
    }
    rollback.purgeOrphanedTables = async block => { await rollback.purgeOrphanedPriceSnapshots(block); };
    rollback.stageHubRetractions = async () => ({ retractionGeneration: null, stagedRetractions: [] });
    rollback.commitAndInvalidateCaches = async () => {};
    return rollback;
}

function runOneBlockReorg(rollback, block) {
    const scope = { firstActionIndex: null, lastActionIndex: null, unlandedAttestBatches: [],
        retractedPriceBatches: [] };
    return rollback.applyRollbackWrites(block, scope, [], [], []);
}

describe('HubDbSync serialized rollback price re-page @regression @tier1', function () {
    it('keeps reorg drains single-flight 12 seconds apart and resumes above the floor', async function () {
        const ctx = makeSync();
        const horizon = 5000 + 1500 * 600;
        for (let i = 1; i <= 6; i++) {
            const row = Object.assign(FIXTURES.price_snapshots(i), { id: i });
            if (i === 1) Object.assign(row, { coin_pair: 'OLD/USD', round_number: 4, block_timestamp: 101 });
            else if (i <= 3) Object.assign(row, { status: 'skipped', block_timestamp: 100 + i });
            ctx.hub.price_snapshots.push(row);
        }
        ctx.sync.getPriceMirrorHorizon = async () => horizon;
        ready(ctx.sync);
        await ctx.sync.bootstrapTable('price_snapshots');
        ctx.sync._bootstrapDrained = true;
        ctx.seen.pages.length = 0;
        const rollback = makePriceRollback(ctx.sync);
        const purge = sinon.stub(sweepSql, 'purgeOrphanedPriceSnapshots').resolves();

        let activeDrains = 0;
        let maxActiveDrains = 0;
        const runTableDrain = ctx.sync.runTableDrain.bind(ctx.sync);
        sinon.stub(ctx.sync, 'runTableDrain').callsFake(async table => {
            activeDrains++;
            maxActiveDrains = Math.max(maxActiveDrains, activeDrains);
            try {
                return await runTableDrain(table);
            } finally {
                activeDrains--;
            }
        });

        let releaseFirst;
        let announceFirst;
        const firstStarted = new Promise(resolve => { announceFirst = resolve; });
        const firstHold = new Promise(resolve => { releaseFirst = resolve; });
        let hold = true;
        ctx.sync.httpGet.callsFake(async path => {
            const match = /^\/hub-db\/snapshot\/(\w+)\?since_id=(\d+)/.exec(path);
            const table = match[1];
            const since = Number(match[2]);
            ctx.seen.pages.push({ table, since });
            if (hold) {
                hold = false;
                announceFirst();
                await firstHold;
            }
            return {
                schema_version: HUB_SCHEMA_VERSION,
                watermark: 9000,
                rows: ctx.hub[table].filter(row => row.id > since).map(row => Object.assign({}, row))
            };
        });

        let now = Date.now();
        const dateNow = sinon.stub(Date, 'now').callsFake(() => now);
        try {
            await runOneBlockReorg(rollback, 100);
            const first = ctx.sync._priceRepageRequest;
            assert.ok(first, 'the committed rollback rail starts the price drain');
            await firstStarted;
            now += 12000;
            await runOneBlockReorg(rollback, 101);
            const second = ctx.sync._priceRepageRequest;
            assert.strictEqual(second, first, 'the second reorg joins the active coordinator');
            releaseFirst();
            await first;

            assert.strictEqual(purge.callCount, 2, 'each one-block reorg runs the price purge');
            assert.strictEqual(maxActiveDrains, 1, 'no price drain overlaps another');
            assert.deepStrictEqual(ctx.seen.pages.map(page => page.since), [3, 3],
                'both same-instance drains resume at the recorded mirror floor');
            assert.strictEqual(ctx.sync.repageOwedSeq('price_snapshots'), undefined);
        } finally {
            purge.restore();
            dateNow.restore();
        }
    });
});

describe('HubDbSync refused own-chain price re-page @regression @tier1', function () {
    it('runs a trailing price drain for a refusal that lands mid-drain', async function () {
        const sync = makeRefusingSync();
        const holds = holdPriceDrains(sync);
        await sync.applyRetraction(REFUSED);
        await sync.applyRetraction(REFUSED);
        assert.strictEqual(sync.bootstrapTable.callCount, 1, 'one drain at a time');
        holds.shift()();
        await turn();
        assert.strictEqual(sync.bootstrapTable.callCount, 2, 'the mid-drain mark gets its own drain');
        await releaseAll(holds);
        assert.strictEqual(sync.repageOwedSeq('price_snapshots'), undefined, 'no price debt left owed');
        assert.strictEqual(sync._refusedPriceRetractionRepage, null);
    });

    it('never strands a refusal that lands as the last drain settles', async function () {
        for (let depth = 0; depth < 10; depth++) {
            const sync = makeRefusingSync();
            const holds = holdPriceDrains(sync);
            await sync.applyRetraction(REFUSED);
            holds.shift()();
            for (let i = 0; i < depth; i++) await Promise.resolve();
            sync.owePriceRepageAfterRefusedRetraction(REFUSED, RANGE);
            await releaseAll(holds);
            assert.strictEqual(sync.repageOwedSeq('price_snapshots'), undefined,
                'a refusal ' + depth + ' microtask(s) after the drain settled was left owed');
        }
    });

    it('leaves a failed price drain owed without looping when no newer mark arrived', async function () {
        const sync = makeRefusingSync();
        sync.bootstrapTable = sinon.stub().resolves(null);
        await sync.applyRetraction(REFUSED);
        await sync._refusedPriceRetractionRepage;
        assert.strictEqual(sync.bootstrapTable.callCount, 1);
        assert.notStrictEqual(sync.repageOwedSeq('price_snapshots'), undefined, 'the debt stays for the bootstrap pass');
    });

    it('leaves a mid-drain mark from another source to the bootstrap loop', async function () {
        const sync = makeRefusingSync();
        const holds = holdPriceDrains(sync);
        await sync.applyRetraction(REFUSED);
        sync.markRepageOwed(['price_snapshots']);
        await releaseAll(holds);
        assert.strictEqual(sync.bootstrapTable.callCount, 1, 'only refusal marks rerun the drain');
        assert.notStrictEqual(sync.repageOwedSeq('price_snapshots'), undefined);
    });
});

// Before certification the debt belongs to the bootstrap loop, which never certifies
// while price_snapshots is owed, so a refusal there only marks it.
describe('HubDbSync refused own-chain price re-page ownership @regression @tier1', function () {
    it('stops looping once the mirror is no longer certified', async function () {
        const sync = makeRefusingSync();
        const holds = holdPriceDrains(sync);
        await sync.applyRetraction(REFUSED);
        await sync.applyRetraction(REFUSED);
        sync._bootstrapDrained = false;
        await releaseAll(holds);
        assert.strictEqual(sync.bootstrapTable.callCount, 1, 'an uncertified mirror re-bootstraps on its own');
        assert.strictEqual(sync._refusedPriceRetractionRepage, null);
    });

    it('only marks the debt while a bootstrap pass is running', async function () {
        const sync = makeRefusingSync();
        sync._bootstrapping = true;
        sync.bootstrapTable = sinon.stub().resolves(9);
        await sync.applyRetraction(REFUSED);
        assert.ok(sync.bootstrapTable.notCalled, 'the running pass owns the drain');
        assert.notStrictEqual(sync.repageOwedSeq('price_snapshots'), undefined, 'the pass cannot certify past it');
    });

    it('only marks the debt before the mirror has certified', async function () {
        const sync = makeRefusingSync();
        sync._bootstrapDrained = false;
        sync.bootstrapTable = sinon.stub().resolves(9);
        await sync.applyRetraction(REFUSED);
        assert.ok(sync.bootstrapTable.notCalled, 'the bootstrap retry owns the drain');
        assert.notStrictEqual(sync.repageOwedSeq('price_snapshots'), undefined);
    });
});
