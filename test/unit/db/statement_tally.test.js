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
const sinon = require('sinon');

const connections = require('../../../src/db/database/connections.js');

function connectionContext(connection){
    return {
        transactionConnection: null,
        circuitState: 'closed',
        circuitOpenUntil: 0,
        circuitFailures: 0,
        circuitThreshold: 100,
        circuitCooldown: 30000,
        pool: { getConnection: sinon.stub().resolves(connection) },
        util: {
            sleep: sinon.stub().resolves(),
            throwError(error){ throw error instanceof Error ? error : new Error(String(error)); }
        }
    };
}

describe('opt-in SQL statement tally', function () {
    const originalFlag = process.env.XCHAIN_INDEXER_STATEMENT_TALLY;

    beforeEach(function () {
        connections.takeStatementTally();
    });

    afterEach(function () {
        if(originalFlag === undefined) delete process.env.XCHAIN_INDEXER_STATEMENT_TALLY;
        else process.env.XCHAIN_INDEXER_STATEMENT_TALLY = originalFlag;
        connections.takeStatementTally();
        sinon.restore();
    });

    it('counts query and execute calls by collapsed statement shape', async function () {
        process.env.XCHAIN_INDEXER_STATEMENT_TALLY = '1';
        const rawConnection = {
            query: sinon.stub().resolves([]),
            execute: sinon.stub().resolves([])
        };
        const connection = await connections.getConnection.call(connectionContext(rawConnection));

        await connection.query('  SELECT *\n FROM widgets WHERE id = ?  ', [1]);
        await connection.query('SELECT * FROM widgets WHERE id = ?', [2]);
        await connection.execute('\n UPDATE widgets SET name = ?   WHERE id = ? ', ['a', 1]);

        assert.deepStrictEqual(connections.takeStatementTally(), {
            total: 3,
            shapes: [
                ['SELECT * FROM widgets WHERE id = ?', 2],
                ['UPDATE widgets SET name = ? WHERE id = ?', 1]
            ]
        });
        assert.deepStrictEqual(connections.takeStatementTally(), { total: 0, shapes: [] });
        assert.strictEqual(rawConnection.query.callCount, 2);
        assert.strictEqual(rawConnection.execute.callCount, 1);
    });

    it('resets the tally when it is taken', function () {
        assert.deepStrictEqual(connections.takeStatementTally(), { total: 0, shapes: [] });
    });

    it('returns the pool connection unchanged when the flag is off', async function () {
        delete process.env.XCHAIN_INDEXER_STATEMENT_TALLY;
        const rawConnection = {
            query: sinon.stub().resolves([]),
            execute: sinon.stub().resolves([])
        };

        const connection = await connections.getConnection.call(connectionContext(rawConnection));

        assert.strictEqual(connection, rawConnection);
        assert.strictEqual(connection.query, rawConnection.query);
        assert.strictEqual(connection.execute, rawConnection.execute);
        await connection.query('SELECT disabled FROM tally');
        assert.deepStrictEqual(connections.takeStatementTally(), { total: 0, shapes: [] });
    });
});
