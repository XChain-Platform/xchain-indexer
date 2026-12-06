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

const assert = require('assert');
const sinon = require('sinon');

const { USAGE, runStatsBackfill } = require('../../../bin/stats-backfill.js');
const statsModel = require('../../../src/db/stats_model.js');

function readiness(ready){
    return ready ? {
        balances: { ready: true, cursor: '918', mode: 'recompute' },
        tokens: { ready: false, cursor: '42', mode: 'recompute' }
    } : {
        balances: { ready: true, cursor: '918', mode: 'recompute' },
        tokens: { ready: true, cursor: '99', mode: 'recompute' }
    };
}

function stubbedDatabase(){
    const db = {
        statsReadiness: sinon.stub(),
        restartStatsFamily: sinon.stub().resolves(),
        restartStatsAll: sinon.stub().resolves()
    };
    for(const method of Object.keys(db))
        assert.strictEqual(typeof statsModel[method], 'function', method + ' must exist on the Database mixin');
    return db;
}

function output(){
    const lines = [];
    const errors = [];
    return { lines, errors, io: { write: line => lines.push(line), error: line => errors.push(line) } };
}

describe('bin/stats-backfill @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('prints ready and counting family status followed by the likely next command', async function(){
        const db = stubbedDatabase();
        db.statsReadiness.resolves(readiness(true));
        const captured = output();

        const code = await runStatsBackfill(['--status'], db, captured.io);

        assert.strictEqual(code, 0);
        assert.deepStrictEqual(captured.lines, [
            'balances ready=yes cursor=918 mode=recompute',
            'tokens ready=no cursor=42 mode=recompute',
            'Next: node bin/stats-backfill.js --status'
        ]);
        assert.deepStrictEqual(captured.errors, []);
        assert.strictEqual(db.statsReadiness.callCount, 1);
    });

    it('restarts one family once and then prints fresh status', async function(){
        const db = stubbedDatabase();
        db.statsReadiness.onFirstCall().resolves(readiness(true));
        db.statsReadiness.onSecondCall().resolves(readiness(false));
        const captured = output();

        const code = await runStatsBackfill(['--restart', 'tokens'], db, captured.io);

        assert.strictEqual(code, 0);
        sinon.assert.calledOnceWithExactly(db.restartStatsFamily, 'tokens');
        sinon.assert.notCalled(db.restartStatsAll);
        assert.deepStrictEqual(captured.lines, [
            'balances ready=yes cursor=918 mode=recompute',
            'tokens ready=yes cursor=99 mode=recompute',
            'Next: node bin/stats-backfill.js --status'
        ]);
    });

    it('routes an all restart through the Database mixin once', async function(){
        const db = stubbedDatabase();
        db.statsReadiness.onFirstCall().resolves(readiness(true));
        db.statsReadiness.onSecondCall().resolves(readiness(false));

        const code = await runStatsBackfill(['--restart', 'all'], db, output().io);

        assert.strictEqual(code, 0);
        sinon.assert.calledOnceWithExactly(db.restartStatsAll);
        sinon.assert.notCalled(db.restartStatsFamily);
    });

    it('rejects an unknown family with the family list and no restart', async function(){
        const db = stubbedDatabase();
        db.statsReadiness.resolves(readiness(true));
        const captured = output();

        const code = await runStatsBackfill(['--restart', 'unknown'], db, captured.io);

        assert.strictEqual(code, 1);
        assert.deepStrictEqual(captured.errors, [
            'Unknown stats family: unknown',
            'Families: balances, tokens, all'
        ]);
        assert.deepStrictEqual(captured.lines, []);
        sinon.assert.notCalled(db.restartStatsFamily);
        sinon.assert.notCalled(db.restartStatsAll);
    });

    it('prints usage for a missing or interactive command', async function(){
        const db = stubbedDatabase();
        const captured = output();

        assert.strictEqual(await runStatsBackfill([], db, captured.io), 1);
        assert.deepStrictEqual(captured.errors, [USAGE]);
        sinon.assert.notCalled(db.statsReadiness);
    });
});
