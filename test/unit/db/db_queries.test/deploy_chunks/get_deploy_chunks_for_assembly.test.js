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
 **********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const crypto = require('crypto');
const sinon = require('sinon');

const { makeDb } = require('../helpers/db_stub');
const DeployChunk = require('../../../../../src/actions/deploy/deploy_chunk.js');

afterEach(function () {
    sinon.restore();
});

function makeRows(){
    const rows = [];
    for(let action = 1; action <= 500; action++)
        rows.push({ chunk_index: 0, total_chunks: 2, code_part: 'a', action_index: action, status_id: 7 });
    rows.push({ chunk_index: 1, total_chunks: 2, code_part: 'b', action_index: 600, status_id: 7 });
    for(let action = 700; action < 1200; action++)
        rows.push({ chunk_index: 0, total_chunks: 2, code_part: 'x', action_index: action, status_id: 8 });
    return rows;
}

function assemblyHandler(indexerDb){
    return new DeployChunk({
        config: {},
        decoderDb: {},
        indexerDb,
        mapper: {},
        util: {},
    }, null);
}

function legacyAssemblyRows(rows, beforeActionIndex){
    return rows.filter(row => row.status_id === 7 && row.action_index < beforeActionIndex)
        .sort((a, b) => a.chunk_index - b.chunk_index || a.action_index - b.action_index);
}

function installBoundedQuery(db, rows){
    sinon.stub(db, 'getAddressId').resolves(17);
    sinon.stub(db, 'getStatusId').resolves(7);
    sinon.stub(db, 'doQuery').callsFake(async (sql, params) => {
        const before = params.at(-1);
        let eligible = rows.filter(row => row.status_id === params[2] && row.action_index < before);
        if(/chunk_index\s*=\s*0/.test(sql))
            eligible = eligible.filter(row => row.chunk_index === 0);
        else if(sql.includes('chunk_index=?'))
            eligible = eligible.filter(row => row.chunk_index === params[3]);
        return eligible.sort((a, b) => a.chunk_index - b.chunk_index || a.action_index - b.action_index).slice(0, 1);
    });
}

async function compareAssembly(rows, declaredHash, beforeActionIndex){
    const legacyDb = {
        getDeployChunksForAssembly: async () => legacyAssemblyRows(rows, beforeActionIndex),
    };
    const boundedDb = makeDb();
    installBoundedQuery(boundedDb, rows);
    const legacy = await assemblyHandler(legacyDb).assembleCode('source', declaredHash, beforeActionIndex);
    const bounded = await assemblyHandler(boundedDb).assembleCode('source', declaredHash, beforeActionIndex);
    assert.deepStrictEqual(bounded, legacy);
}

describe('Database.getDeployChunksForAssembly() bounded reads @regression @tier1', function () {
    it('returns only the lowest valid carrier per required position', async function () {
        const db = makeDb();
        const rows = makeRows();
        sinon.stub(db, 'getAddressId').resolves(17);
        sinon.stub(db, 'getStatusId').resolves(7);
        const query = sinon.stub(db, 'doQuery').callsFake(async (sql, params) => {
            if(sql.includes('INNER JOIN')) return rows.filter(row => row.status_id === 7);
            const eligible = rows.filter(row => row.status_id === params[2] && row.action_index < params.at(-1));
            const selected = sql.includes('chunk_index=?')
                ? eligible.filter(row => row.chunk_index === params[3])
                : eligible;
            return selected.sort((a, b) => a.chunk_index - b.chunk_index || a.action_index - b.action_index).slice(0, 1);
        });

        const result = await db.getDeployChunksForAssembly('source', 'hash', 2000);

        assert.deepStrictEqual(result.map(row => row.action_index), [1, 600]);
        assert.ok(query.callCount <= 3, 'one assembly must use at most 1 + total_chunks seeks');
        assert.ok(query.alwaysCalledWithMatch(sinon.match.string, sinon.match.array.contains([17, 'hash', 7])));
        const firstSql = query.firstCall.args[0].replace(/\s+/g, ' ');
        assert.doesNotMatch(firstSql, /chunk_index\s*=/);
        assert.match(firstSql,
            /ORDER BY chunk_index ASC, action_index ASC LIMIT 1/);
        assert.match(query.secondCall.args[0].replace(/\s+/g, ' '),
            /chunk_index=\?.*ORDER BY action_index ASC LIMIT 1/);
    });

    it('does not query carrier rows for an unknown source or status', async function () {
        const db = makeDb();
        const query = sinon.stub(db, 'doQuery');
        sinon.stub(db, 'getAddressId').onFirstCall().resolves(null).onSecondCall().resolves(17);
        sinon.stub(db, 'getStatusId').resolves(null);

        assert.deepStrictEqual(await db.getDeployChunksForAssembly('missing', 'hash', 10), []);
        assert.deepStrictEqual(await db.getDeployChunksForAssembly('source', 'hash', 10), []);
        assert.strictEqual(query.callCount, 0);
    });

    it('preserves legacy assembly verdicts across gaps, duplicates, totals and bounds', async function () {
        const code = 'module.exports = 1;';
        const hash = crypto.createHash('sha256').update(code).digest('hex');
        const b64 = Buffer.from(code).toString('base64');
        const split = Math.ceil(b64.length / 2);
        const complete = [
            { chunk_index: 0, total_chunks: 2, code_part: b64.slice(0, split), action_index: 1, status_id: 7 },
            { chunk_index: 0, total_chunks: 4, code_part: 'wrong', action_index: 2, status_id: 7 },
            { chunk_index: 1, total_chunks: 9, code_part: b64.slice(split), action_index: 3, status_id: 7 },
            { chunk_index: 0, total_chunks: 2, code_part: 'ignored', action_index: 4, status_id: 8 },
        ];
        const cases = [
            { rows: [], before: 10 },
            { rows: [{ chunk_index: 1, total_chunks: 2, code_part: 'YQ==', action_index: 1, status_id: 7 }], before: 10 },
            { rows: [complete[0], { ...complete[2], chunk_index: 2, total_chunks: 3 }], before: 10 },
            { rows: complete, before: 10 },
            { rows: complete, before: 3 },
        ];
        for(const item of cases)
            await compareAssembly(item.rows, hash, item.before);
    });
});
