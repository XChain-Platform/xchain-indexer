// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// DELEGATE v1 and v3 with a digit-only TARGET_CONTRACT_INDEX long enough that Number()
// gives Infinity. The driver writes a non-finite number as a bare identifier the server
// refuses, so the doQuery stub here throws exactly there. Where that read is reached the
// action now settles as no match; every shape that completed before keeps its status.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const { VALID_PUBKEY, delegateData, useDelegateHarness } = require('./helpers/delegate_harness.js');

const HUGE = '9'.repeat(309);

let indexer, handler;
const bind = (h) => { ({ indexer, handler } = h); };

// The server's answer to a statement: a non-finite number bind fails, anything else matches.
function serverLike(rows){
    indexer.indexerDb.doQuery.callsFake(async (sql, args = []) => {
        if(args.some((a) => typeof a === 'number' && !Number.isFinite(a)))
            throw Object.assign(new Error("Unknown column 'Infinity' in 'where clause'"), { errno: 1054 });
        return rows;
    });
}

async function run(format, params){
    const data = delegateData({ FORMAT: format });
    await handler.parse(params, data, null);
    return data['STATUS'];
}

describe('Delegate non-finite TARGET_CONTRACT_INDEX @regression @tier2', function () {
    useDelegateHarness(bind);

    it('v1 with a known SOURCE settles as no active contract stake instead of throwing', async function () {
        serverLike([{ 1: 1 }]);
        indexer.indexerDb.getAddressId.resolves(1);
        indexer.indexerDb.getTickerId.resolves(2);
        assert.strictEqual(await run(1, ['1', VALID_PUBKEY, HUGE, 'TEST']), 'invalid: SOURCE (no active contract stake)');
    });

    it('v3 with known ids settles as no active contract delegation instead of throwing', async function () {
        serverLike([{ 1: 1 }]);
        indexer.indexerDb.getAddressId.resolves(10);
        indexer.indexerDb.getTickerId.resolves(2);
        indexer.indexerDb.getPubkeyId.resolves(3);
        assert.strictEqual(await run(3, ['3', VALID_PUBKEY, HUGE, 'TEST']), 'invalid: no active contract delegation');
    });

    it('keeps the statuses of the shapes that never reached the read', async function () {
        serverLike([{ 1: 1 }]);
        indexer.indexerDb.getAddressId.resolves(null);
        assert.strictEqual(await run(1, ['1', VALID_PUBKEY, HUGE, 'TEST']), 'invalid: SOURCE (no active contract stake)');
        assert.strictEqual(await run(1, ['1', VALID_PUBKEY, HUGE, '']), 'invalid: TICK (required)');
        assert.strictEqual(await run(3, ['3', VALID_PUBKEY, HUGE, 'TEST']), 'invalid: no active contract delegation');
    });

    it('binds a finite index unchanged', async function () {
        serverLike([{ 1: 1 }]);
        indexer.indexerDb.getAddressId.resolves(1);
        indexer.indexerDb.getTickerId.resolves(2);
        assert.strictEqual(await run(1, ['1', VALID_PUBKEY, '5', 'TEST']), 'valid');
        const stakeCall = indexer.indexerDb.doQuery.getCalls().find((c) => /FROM contract_stakes/.test(c.args[0])
            && /target_contract_index/.test(c.args[0]));
        assert.strictEqual(stakeCall.args[1][0], 5);
    });
});
