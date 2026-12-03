'use strict';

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
const { PUBKEY, makeData, makeUnstakeContext } = require('./helpers/unstake_context.js');

describe('UNSTAKE contract source scope @regression @tier1', function () {
    afterEach(() => sinon.restore());

    it('refunds and deactivates only the calling source rows', async function () {
        const { indexer, handler } = makeUnstakeContext();
        indexer.indexerDb.getContract.resolves({ cooldown_blocks: 20 });
        indexer.indexerDb.getActiveContractStakeByPubkey.onFirstCall().resolves({
            source_id: 42, amount: '110',
        });
        indexer.indexerDb.getActiveContractStakeByPubkey.onSecondCall().resolves({
            source_id: 42, amount: '10',
        });

        const d = makeData({ FORMAT: 1 });
        await handler.parse(['1', PUBKEY, '5', 'TEST'], d, null);

        assert.strictEqual(d.STATUS, 'valid');
        assert.strictEqual(d.AMOUNT, '10');
        assert.strictEqual(indexer.indexerDb.getActiveContractStakeByPubkey.callCount, 2);
        assert.deepStrictEqual(
            indexer.indexerDb.getActiveContractStakeByPubkey.secondCall.args[4],
            { undeactivatedOnly: true, sourceId: 42 });
        assert.strictEqual(
            indexer.indexerDb.setContractStakeDeactivationByPubkey.firstCall.args[5], 42);
    });

    it('keeps the cross-source legacy aggregate while the gate is unarmed', async function () {
        const { indexer, handler } = makeUnstakeContext();
        handler.config.NETWORK = 'testnet';
        indexer.indexerDb.getContract.resolves({ cooldown_blocks: 20 });
        indexer.indexerDb.getActiveContractStakeByPubkey.resolves({
            source_id: 42, amount: '110',
        });

        const d = makeData({ FORMAT: 1 });
        await handler.parse(['1', PUBKEY, '5', 'TEST'], d, null);

        assert.strictEqual(d.STATUS, 'valid');
        assert.strictEqual(d.AMOUNT, '110');
        assert.strictEqual(indexer.indexerDb.getActiveContractStakeByPubkey.callCount, 1);
        assert.strictEqual(
            indexer.indexerDb.setContractStakeDeactivationByPubkey.firstCall.args[5], null);
    });
});
