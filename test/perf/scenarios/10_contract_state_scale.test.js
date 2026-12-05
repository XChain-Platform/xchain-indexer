'use strict';

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Utility = require('../../../src/utility');
const { createDatabases, indexerQuery, closeAll } = require('../../integration/setup/db-connection');
const ReportGenerator = require('../setup/report-generator');
const scale = require('../setup/contract-state-scale');

const SIZES = [0, 1000, 10000, 100000];
const SQL_DIR = path.resolve(__dirname, '../../../src/sql');
const TABLES = ['index_statuses', 'index_pubkeys', 'index_tickers',
    'contract_stakes', 'contract_unstakes', 'contract_delegations'];
const BLOCK = 1000000;
const reporter = new ReportGenerator();

const STAKE_SQL = `SELECT cs.action_index, cs.signing_pubkey_id, ip.pubkey,
                          cs.tick_id, t.tick, cs.amount
                   FROM contract_stakes cs
                       LEFT JOIN index_pubkeys ip ON ip.id=cs.signing_pubkey_id
                       LEFT JOIN index_tickers t ON t.id=cs.tick_id
                   WHERE cs.target_contract_index=? AND cs.status_id=?
                     AND cs.activation_block <= ?
                     AND (cs.deactivation_block IS NULL OR cs.deactivation_block > ?)`;

const GOVERNING_SQL = `SELECT d.action_index AS delegation_action_index,
                              d.source_id, d.signing_pubkey_id,
                              d.target_contract_index, d.tick_id
                       FROM contract_delegations d
                       WHERE d.status_id=? AND d.tick_id IS NOT NULL
                         AND d.activation_block <= ?
                         AND (d.deactivation_block IS NULL OR d.deactivation_block > ?)
                         AND NOT EXISTS (
                             SELECT 1 FROM contract_delegations d2
                             WHERE d2.target_contract_index=d.target_contract_index
                               AND d2.source_id=d.source_id AND d2.tick_id=d.tick_id
                               AND d2.status_id=? AND d2.activation_block <= ?
                               AND (d2.deactivation_block IS NULL OR d2.deactivation_block > ?)
                               AND (d2.activation_block > d.activation_block
                                    OR (d2.activation_block=d.activation_block
                                        AND d2.action_index > d.action_index)))
                       ORDER BY d.activation_block ASC, d.action_index ASC`;

function sqlStatements(file) {
    return fs.readFileSync(path.join(SQL_DIR, file + '.sql'), 'utf8')
        .replace(/--[^\n]*/g, '').split(';').map(s => s.trim()).filter(Boolean);
}

async function loadSchemas() {
    for (const table of TABLES)
        for (const statement of sqlStatements(table)) await indexerQuery(statement);
}

async function insertChunks(prefix, rows, width) {
    const chunkSize = 500;
    for (let start = 0; start < rows.length; start += chunkSize) {
        let chunk = rows.slice(start, start + chunkSize);
        let marks = chunk.map(() => '(' + Array(width).fill('?').join(',') + ')').join(',');
        await indexerQuery(prefix + marks, chunk.flat());
    }
}

function pubkey(id) {
    return BigInt(id).toString(16).padStart(64, '0');
}

async function resetRows() {
    for (const table of ['contract_unstakes', 'contract_stakes', 'contract_delegations',
        'index_pubkeys', 'index_tickers', 'index_statuses'])
        await indexerQuery('DELETE FROM ' + table);
    await indexerQuery("INSERT INTO index_statuses (id,status) VALUES (1,'valid'),(2,'pending')");
    await indexerQuery("INSERT INTO index_tickers (id,tick,block_index) VALUES (1,'BENCH',1)");
}

async function seedStakeRows(count) {
    let keys = Array.from({ length: count }, (_, i) => [i + 1, pubkey(i + 1)]);
    await insertChunks('INSERT INTO index_pubkeys (id,pubkey) VALUES ', keys, 2);
    let rows = Array.from({ length: count }, (_, i) => [
        i + 1, i + 1, 3, i + 1, 42, 1, '0.00000001', 1, 1, 1, null
    ]);
    await insertChunks(`INSERT INTO contract_stakes
        (action_index,source_id,version,signing_pubkey_id,target_contract_index,tick_id,
         amount,status_id,block_index,activation_block,deactivation_block) VALUES `, rows, 11);
}

async function seedDelegations(count, stacked) {
    let rows = Array.from({ length: count }, (_, i) => [
        i + 1, stacked ? 1 : i + 1, i + 1, 42, 1, 1, 1, 1, null
    ]);
    await insertChunks(`INSERT INTO contract_delegations
        (action_index,source_id,signing_pubkey_id,target_contract_index,tick_id,status_id,
         block_index,activation_block,deactivation_block) VALUES `, rows, 9);
}

async function benchmarkStake(count, util) {
    await resetRows();
    await seedStakeRows(count);
    let result = await scale.timedQuery(indexerQuery, STAKE_SQL, [42, 1, BLOCK, BLOCK]);
    return { rows: result.rows.length, queryMs: result.queryMs,
        ...scale.measureStakeRows(util, result.rows) };
}

async function benchmarkDelegations(count, stacked) {
    await resetRows();
    await seedDelegations(count, stacked);
    let args = [1, BLOCK, BLOCK, 1, BLOCK, BLOCK];
    let explain = scale.jsonSafe(await indexerQuery('EXPLAIN ' + GOVERNING_SQL, args));
    let result = await scale.timedQuery(indexerQuery, GOVERNING_SQL, args);
    return { rows: result.rows.length, queryMs: result.queryMs,
        ...scale.measureDelegationRows(result.rows), explain };
}

function printResult(result) {
    console.log(scale.stringifyJsonSafe(result));
}

const suite = process.env.PERF_CONTRACT_STATE_SCALE === '1' ? describe : describe.skip;

suite('10 Contract stake and delegation scale', function () {
    this.timeout(0);
    const results = [];

    before(async function () {
        await createDatabases(__filename);
        await loadSchemas();
    });

    after(async function () {
        reporter.writeJson({ name: 'contract-state-scale', results }, '10-contract-state-scale');
        await closeAll();
    });

    for (const count of SIZES) {
        it(`reports phase timings at ${count} rows`, async function () {
            let stake = await benchmarkStake(count, new Utility());
            let distinct = await benchmarkDelegations(count, false);
            let stacked = await benchmarkDelegations(count, true);
            let result = { count, stake, delegationDistinctSlots: distinct,
                delegationStackedSlot: stacked };
            results.push(result);
            printResult(result);
            assert.strictEqual(stake.rows, count);
            assert.strictEqual(distinct.rows, count);
            assert.strictEqual(stacked.rows, count === 0 ? 0 : 1);
        });
    }
});
