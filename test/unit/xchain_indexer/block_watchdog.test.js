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
 * Block-processing watchdog safety
 *
 * XChainIndexer watches each block for a completed database statement inside
 * BLOCK_PROCESS_TIMEOUT. If processing hangs, the watchdog must REJECT so the
 * surrounding catch fires: it rolls
 * back the block's writes and (crucially) does NOT advance `lastIndexerBlock` (that
 * assignment runs only after a successful commit), so the same block is retried on the
 * next loop rather than silently skipped. A watchdog that failed to reject would hang
 * the indexer on one block forever with no recovery path.
 *
 * This pins the watchdog primitive's three safety properties:
 *   1. fast block -> resolves with the real result (no false timeout)
 *   2. slow block -> rejects with a labeled "Watchdog timeout" error (fires rollback/retry)
 *   3. a block that throws (e.g. SanityError) -> its own rejection propagates (also
 *      rolls back; the timeout doesn't swallow real errors)
 *
 * Note: a timed-out block is retried, not skipped. By design this never silently drops a
 * block). The halt risk from a block that ALWAYS times out is mitigated upstream by the
 * VM's deterministic gas/CPU bounds + the BigInt/RegExp restriction (see xchain-vm
 * vmRestrict / native-dos suites), so no single EXECUTE can sit in this timeout.
 ********************************************************************/

const assert = require('assert');

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';
const Utility = require('../../../src/utility.js');
const blockParseMethods = require('../../../src/XChainIndexer/block_parse');
const transactionQueries = require('../../../src/db/database/transaction_queries');

// The stand-in for a hung block is a promise that never settles, not a timed one.
// withTimeout() races the operand against its own deadline, so the operand's only
// job is to stay pending; a fixed-delay timer would add a dangling handle and a
// second clock that no assertion here reads.
const hungBlock = () => new Promise(() => {});

function makeIndexer(query, windowMs, statementCount) {
    const abandoned = [];
    const db = Object.assign({}, transactionQueries, {
        transactionConnection: { query },
        util: new Utility(),
        assertTxNotFenced: () => {},
        getConnection: async function () { return this.transactionConnection; },
        currentTxEpoch: () => 1,
        runInTxEpoch: (epoch, fn) => fn(),
        commitTransaction: async () => true
    });
    const indexer = Object.assign({}, blockParseMethods, {
        config: { BLOCK_PROCESS_TIMEOUT: windowMs, GENESIS_BLOCK: 0 },
        util: new Utility(),
        indexerDb: db,
        openBlockTransaction: async () => false,
        runBlockPasses: async () => {
            for(let i = 0; i < statementCount; i++)
                await db[i % 2 === 0 ? 'doQuery' : 'doQueryStrict']('SELECT 1');
            return ['ledger', 'actions', 'contracts'];
        },
        afterBlockCommit: async (blk, result, lastDecoderBlock) => lastDecoderBlock,
        abandonBlock: async (error) => { abandoned.push(error); }
    });
    indexer.abandoned = abandoned;
    return indexer;
}

const blk = { blockToParse: 43, blockTime: 1, rawBlockTime: 1, blockTransactions: [] };

describe('Block-processing watchdog (withTimeout) @regression @tier1', function () {
    let util;
    beforeEach(function () { util = new Utility(); });

    it('resolves with the block result when processing finishes within budget', async function () {
        const result = await util.withTimeout(Promise.resolve(['ledger', 'actions', 'contracts']), 100, 'block 5');
        assert.deepStrictEqual(result, ['ledger', 'actions', 'contracts']);
    });

    it('rejects with a labeled Watchdog timeout when processing exceeds the budget', async function () {
        const slow = hungBlock();
        await assert.rejects(
            () => util.withTimeout(slow, 20, 'block 7'),
            (err) => {
                assert.match(err.message, /Watchdog timeout/);
                assert.match(err.message, /block 7/);          // names the stuck block for the log
                assert.match(err.message, /exceeded 20ms/);
                return true;
            }
        );
    });

    it('propagates a block-processing error (not just timeouts) so it still rolls back', async function () {
        const failing = Promise.reject(new Error('SanityError: supply mismatch'));
        await assert.rejects(
            () => util.withTimeout(failing, 1000, 'block 9'),
            /SanityError: supply mismatch/
        );
    });

    it('defaults the label to "operation" when none is given', async function () {
        const slow = hungBlock();
        await assert.rejects(() => util.withTimeout(slow, 10), /Watchdog timeout: operation exceeded 10ms/);
    });
});

describe('Block-processing no-progress watchdog @regression @tier1', function () {
    it('commits a slow block while statements keep completing inside the window', async function () {
        const indexer = makeIndexer(
            () => new Promise(resolve => setTimeout(() => resolve([]), 60)),
            100,
            7
        );

        const result = await indexer.processBlock(blk, 42, 43, null);

        assert.strictEqual(result.committed, true);
        assert.strictEqual(result.stop, false);
        assert.deepStrictEqual(indexer.abandoned, []);
    });

    it('abandons a block when one statement never settles for the window', async function () {
        const indexer = makeIndexer(() => hungBlock(), 100, 1);

        const result = await indexer.processBlock(blk, 42, 43, null);

        assert.strictEqual(result.committed, false);
        assert.strictEqual(result.stop, true);
        assert.strictEqual(indexer.abandoned.length, 1);
        assert.match(indexer.abandoned[0].message,
            /Watchdog timeout: block 43 exceeded 100ms/);
    });

    it('ignores completed background queries while an in-transaction statement is stuck', async function () {
        let signalStatementStarted;
        const statementStarted = new Promise(resolve => { signalStatementStarted = resolve; });
        const indexer = makeIndexer(() => {
            signalStatementStarted();
            return hungBlock();
        }, 100, 1);
        const backgroundConnection = {
            query: async () => [],
            release: async () => {}
        };
        const backgroundDb = Object.assign({}, transactionQueries, {
            transactionConnection: null,
            util: new Utility(),
            assertTxNotFenced: () => {},
            getConnection: async () => backgroundConnection
        });
        Object.defineProperty(backgroundDb, '_blockProgressAt', {
            get: () => indexer.indexerDb._blockProgressAt,
            set: value => { indexer.indexerDb._blockProgressAt = value; }
        });

        indexer.indexerDb._blockProgressAt = 12345;
        await backgroundDb.doQuery('SELECT 1');
        assert.strictEqual(indexer.indexerDb._blockProgressAt, 12345);

        const processing = indexer.processBlock(blk, 42, 43, null);
        await statementStarted;

        const backgroundQueries = [30, 60, 90].map(delay => new Promise(resolve => {
            setTimeout(() => resolve(backgroundDb.doQuery('SELECT 1')), delay);
        }));
        const result = await processing;
        await Promise.all(backgroundQueries);

        assert.strictEqual(result.committed, false);
        assert.strictEqual(result.stop, true);
        assert.strictEqual(indexer.abandoned.length, 1);
        assert.match(indexer.abandoned[0].message,
            /Watchdog timeout: block 43 exceeded 100ms/);
    });
});
