// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');

const { writeContractRows } = require('../../../../src/actions/deploy/contract_rows.js');

function makeRun(overrides = {}){
    return Object.assign({
        data: { ACTION_INDEX: 10, SOURCE: 'source', BLOCK_INDEX: 5 },
        status: 'invalid: CODE_HASH (assembly mismatch)',
        code: 'assembled source',
        codeHash: 'hash',
        isChunked: true,
        cooldownBlocks: 0,
        slashDestination: null,
        declaredMeta: null,
        declaredPermissions: null,
        declaredMaxTakeBps: null,
        constructorError: false,
    }, overrides);
}

async function storedCode(network, overrides){
    const createContract = sinon.stub().resolves();
    const deploy = {
        config: { NETWORK: network, COIN: 'BTC' },
        indexerDb: {
            createContract,
            deleteContract: sinon.stub().resolves(),
            createContractPermission: sinon.stub().resolves(),
        },
    };
    await writeContractRows(deploy, makeRun(overrides));
    return createContract.firstCall.args[0].CODE;
}

describe('Chunked DEPLOY rejected source storage cap @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('stores no second source copy for a rejected chunked assembler after activation', async function () {
        assert.strictEqual(await storedCode('regtest'), '');
    });

    it('preserves pre-activation and paid-source behavior', async function () {
        assert.strictEqual(await storedCode('mainnet'), 'assembled source');
        assert.strictEqual(await storedCode('regtest', { status: 'valid' }), 'assembled source');
        assert.strictEqual(await storedCode('regtest', { isChunked: false }), 'assembled source');
    });
});
