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
 ********************************************************************/

'use strict';

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');
const sinon  = require('sinon');

const Database = require('../../../../src/db');
const gateRegistry = require('../../../../src/consensus/gate_registry');
const { obtainCode } = require('../../../../src/actions/deploy/code_source');
const schemaBaseline = require('../../../fixtures/schema-baseline.json').baseline;

const SQL_DIR = path.join(__dirname, '..', '..', '..', '..', 'src', 'sql');

function columnsOf(table){
    const raw = fs.readFileSync(path.join(SQL_DIR, table + '.sql'), 'utf8');
    const parsed = Database.prototype.parseExpectedColumns.call(
        { stripSqlLineComments: Database.prototype.stripSqlLineComments }, raw);
    assert.ok(parsed, table + '.sql did not yield a CREATE TABLE schema');
    const names = new Set(parsed.map(column => column.name));
    for(const column of schemaBaseline[table] || [])
        assert.ok(names.has(column.name), table + '.' + column.name + ' from schema-baseline.json is absent from its DDL');
    return names;
}

function assertSqlColumnsExist(sql){
    const aliases = new Map();
    for(const match of sql.matchAll(/\b(?:FROM|JOIN)\s+([a-z_][a-z0-9_]*)\s+([a-z_][a-z0-9_]*)/gi))
        aliases.set(match[2], match[1]);
    assert.ok(aliases.size > 0, 'chunkGroupConsumed SQL declared no table aliases');

    for(const match of sql.matchAll(/\b([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\b/gi)){
        const table = aliases.get(match[1]);
        assert.ok(table, 'unknown SQL table alias ' + match[1]);
        assert.ok(columnsOf(table).has(match[2]), table + '.' + match[2] + ' is absent from its DDL');
    }
}

async function runCheck({ active = true, sourceId = 17, rows = [], hash = 'hash' } = {}){
    const indexerDb = {
        getAddressId: sinon.stub().resolves(sourceId),
        doQuery: sinon.stub().resolves(rows),
    };
    const chunkStore = {
        assembleCode: sinon.stub().resolves({
            code: 'source', error: null, incomplete: false, consumptionMarker: 9,
        }),
    };
    sinon.stub(gateRegistry, 'activeAt').returns(active);
    const result = await obtainCode({
        config: { NETWORK: 'regtest', COIN: 'BTC' }, indexerDb, chunkStore,
    }, {
        SOURCE: 'source', BLOCK_INDEX: 11, ACTION_INDEX: 29, CODE_HASH_PARAM: hash,
    }, true, null);
    return { result, indexerDb, chunkStore };
}

describe('DEPLOY chunk-group consumption SQL schema @regression @tier1', function () {
    afterEach(() => sinon.restore());

    it('skips the lookup while the hardening gate is inactive', async function () {
        const run = await runCheck({ active: false });
        sinon.assert.notCalled(run.indexerDb.getAddressId);
        sinon.assert.notCalled(run.indexerDb.doQuery);
    });

    it('skips the lookup when the source address is unknown', async function () {
        const run = await runCheck({ sourceId: null });
        sinon.assert.calledOnce(run.indexerDb.getAddressId);
        sinon.assert.notCalled(run.indexerDb.doQuery);
    });

    it('skips the lookup for a hash its column cannot hold', async function () {
        const run = await runCheck({ hash: 'a'.repeat(63) + '\u{1F600}' });
        sinon.assert.notCalled(run.indexerDb.doQuery);
        sinon.assert.calledOnce(run.chunkStore.assembleCode);
    });

    it('reports a consumed group from a matching execution row', async function () {
        const run = await runCheck({ rows: [{ consumed: 1 }] });
        assert.strictEqual(run.result.error, 'invalid: CODE_HASH (chunk group consumed)');
        sinon.assert.notCalled(run.chunkStore.assembleCode);
    });

    it('continues assembly when no execution row consumed the group', async function () {
        const run = await runCheck();
        assert.strictEqual(run.result.error, null);
        sinon.assert.calledOnce(run.chunkStore.assembleCode);
    });

    it('binds the lookup in source, hash and action order against declared DDL columns', async function () {
        const run = await runCheck();
        sinon.assert.calledOnce(run.indexerDb.doQuery);
        const [sql, args] = run.indexerDb.doQuery.firstCall.args;
        assert.deepStrictEqual(args, [17, 'hash', 29, 17, 'hash', 29]);
        assertSqlColumnsExist(sql);
    });
});
