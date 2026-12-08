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

const blockPasses = require('../../../src/XChainIndexer/block_passes.js');
const stateCommitment = require('../../../src/state_commitment/index.js');
const stateCommitAct = require('../../../src/consensus/gates/state_commitment_gate.js');

describe('stats finalizeBlock hook @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('runs after block creation, markets, sanity and active state roots', async function(){
        const calls = [];
        const indexerDb = {
            refreshTokenSuppliesForBlock: sinon.stub().resolves(),
            createBlock: sinon.stub().callsFake(async () => { calls.push('createBlock'); return [1, 2, 3]; }),
            sanityCheck: sinon.stub().callsFake(async () => { calls.push('sanityCheck'); }),
            refreshStatsForBlock: sinon.stub().callsFake(async () => { calls.push('refreshStatsForBlock'); })
        };
        const context = {
            indexerDb,
            actions: { vm: { endBlock: sinon.spy() } },
            util: { processMarketUpdates: sinon.stub().callsFake(async () => { calls.push('processMarketUpdates'); }) },
            config: { COIN: 'BTC', NETWORK: 'regtest' }
        };
        sinon.stub(stateCommitAct, 'isStateCommitmentActivationBlock').returns(false);
        sinon.stub(stateCommitment, 'computeAndStoreRoots').callsFake(async () => { calls.push('computeAndStoreRoots'); });

        const result = await blockPasses.finalizeBlock.call(context, {
            blockToParse: 42, blockTime: 1000, rawBlockTime: 999
        }, true);
        assert.deepStrictEqual(result, [1, 2, 3]);
        assert.deepStrictEqual(calls, [
            'createBlock', 'processMarketUpdates', 'sanityCheck',
            'computeAndStoreRoots', 'refreshStatsForBlock'
        ]);
        sinon.assert.calledWithExactly(indexerDb.refreshStatsForBlock, 42);
    });

    it('still runs last when state commitments are inactive', async function(){
        const calls = [];
        const context = {
            indexerDb: {
                refreshTokenSuppliesForBlock: sinon.stub().resolves(),
                createBlock: sinon.stub().callsFake(async () => { calls.push('createBlock'); return ['l', 'a', 'c']; }),
                sanityCheck: sinon.stub().callsFake(async () => { calls.push('sanityCheck'); }),
                refreshStatsForBlock: sinon.stub().callsFake(async () => { calls.push('refreshStatsForBlock'); })
            },
            actions: { vm: null },
            util: { processMarketUpdates: sinon.stub().callsFake(async () => { calls.push('processMarketUpdates'); }) },
            config: { COIN: 'DOGE', NETWORK: 'testnet' }
        };
        await blockPasses.finalizeBlock.call(context, {
            blockToParse: 9, blockTime: 1000, rawBlockTime: 999
        }, false);
        assert.deepStrictEqual(calls, ['createBlock', 'processMarketUpdates', 'sanityCheck', 'refreshStatsForBlock']);
    });
});
