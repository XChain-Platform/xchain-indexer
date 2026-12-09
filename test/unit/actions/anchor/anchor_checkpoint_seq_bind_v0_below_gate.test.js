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

const assert = require('assert');
const { createBaseData } = require('../../../fixtures/mocks');
const { armAnchor, disarmAnchor, v0Params } = require('./anchor.test/helpers/anchor_fixtures.js');
const protocolChanges = require('../../../../src/protocol_changes.js');

const anchorActivation = protocolChanges.copy('anchor_activation.ANCHOR_ACTIVATION');
const BIND_GATE = 'anchor_checkpoint_seq_bind_activation.ANCHOR_CHECKPOINT_SEQ_BIND_ACTIVATION';

describe('ANCHOR v0 checkpoint sequence binding below gate @regression @tier3', function () {
    require('../../../helpers/indexer_env.js').useIndexerEnv('BTC', 'mainnet');
    for(const network of ['mainnet', 'testnet']){
        it('keeps ' + network + ' sequence and snapshot independent on the all-rows watermark', async function () {
            const armed = armAnchor();
            try{
                armed.indexer.config.NETWORK = network;
                const db = armed.indexer.indexerDb;
                const data = createBaseData({
                    ACTION: 'ANCHOR',
                    FORMAT: 0,
                    COIN: 'DOGE',
                    BLOCK_INDEX: anchorActivation[network] + 1,
                });

                await armed.handler.parse(v0Params({
                    network,
                    sections: [{ chain: 'BTC', seq: '901', snapshot: '100' }],
                }), data, null);

                const bindingActive = protocolChanges.activeAt(
                    BIND_GATE, network, 'DOGE', data.BLOCK_INDEX, null);
                if(bindingActive) assert.match(data.STATUS, /^invalid: SECTION 0 CHECKPOINT_SEQ \(/);
                else assert.strictEqual(data.STATUS, 'valid');
                assert.strictEqual(db.createAnchorAction.callCount, 1);
                assert.strictEqual(db.getMaxAnchorCheckpointSeq.callCount, bindingActive ? 0 : 1);
                if(!bindingActive){
                    const watermarkRead = db.getMaxAnchorCheckpointSeq.firstCall;
                    assert.strictEqual(watermarkRead.args[0], 'BTC');
                    assert.strictEqual(watermarkRead.args[1], network);
                    assert.ok(!watermarkRead.args[2]);
                }
            } finally {
                disarmAnchor(armed);
            }
        });
    }
});
