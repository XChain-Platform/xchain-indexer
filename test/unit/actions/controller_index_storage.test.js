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
 **********************************************************************
 *
 * A bind stores the CONTROLLER text it was given. The contract lookup reads the leading
 * digits of a text the column refuses, so such a bind is refused. Every bind and unbind that stored before keeps its verdict.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert  = require('assert');
const sinon   = require('sinon');
const Address = require('../../../src/actions/address.js');
const { createMockIndexer, createBaseData } = require('../../fixtures/mocks');
const { buildIssue, makeData } = require('./token/issue.test/helpers/fixture');

const REFUSED = 'invalid: CONTROLLER (format)';
// Texts whose leading digits name a contract, as the server's own comparison reads them.
const LOOSE   = ['40\u0000', '40 x', '40abc'];
const STORED  = ['40', '040', '40.0', '4e1'];
const LIVE    = { action_index: 30, contract_index: 40, is_unbind: 0, cooldown_blocks: 0, cooldown_end_block: null };

function liveContract(db, effective){
    db.getContract     = sinon.stub().resolves({
        action_index: 40, status_id: 1,
        code: 'module.exports={guard:function(){return true}}',
    });
    db.getStatusString = sinon.stub().resolves('valid');
    db.getAddressId    = sinon.stub().resolves(7);
    db.getTickerId     = sinon.stub().resolves(8);
    db.createAddress   = sinon.stub().resolves(7);
    db.getEffectiveAddressController = sinon.stub().resolves(effective);
    db.getEffectiveTokenController   = sinon.stub().resolves(effective);
    db.recordAddressControllerEvent  = sinon.stub().resolves();
    db.recordTokenControllerEvent    = sinon.stub().resolves();
}

async function bindAddress(controller, unbind = '', effective = null){
    const indexer = createMockIndexer();
    liveContract(indexer.indexerDb, effective);
    const data = createBaseData({ ACTION: 'ADDRESS', FORMAT: 1 });
    const vm = { execute: sinon.stub().resolves({ success: true, gasUsed: 1000 }) };
    await new Address({ config: indexer.config, util: indexer.util, mapper: indexer.mapper,
        indexerDb: indexer.indexerDb, vm })
        .parse(['1', controller, 'transfer', '10', unbind, ''], data, null);
    return { status: data.STATUS, event: indexer.indexerDb.recordAddressControllerEvent.args[0] };
}

async function bindToken(controller, unbind = '', effective = null){
    const { indexer, actionsCtx, handler } = buildIssue();
    actionsCtx.vm = { execute: sinon.stub().resolves({ success: true, gasUsed: 1000 }) };
    liveContract(indexer.indexerDb, effective);
    const data = makeData({ FORMAT: 6, BLOCK_INDEX: 100 });
    indexer.indexerDb.getTokenInfo.resolves({ TICK: 'TEST', TICK_ID: 8, OWNER: data.SOURCE, SUPPLY: '0', DECIMALS: '0' });
    await handler.parse(['6', 'TEST', controller, 'transfer', '10', unbind, ''], data, null);
    return { status: indexer.indexerDb.createIssue.firstCall.args[0].STATUS, event: indexer.indexerDb.recordTokenControllerEvent.args[0] };
}

for(const [name, bind] of [['ADDRESS', bindAddress], ['ISSUE', bindToken]]){
    describe(name + ' controller index storage', function () {
        afterEach(() => sinon.restore());

        it('refuses a bind the controller column cannot store', async function () {
            for(const text of LOOSE)
                assert.deepStrictEqual(await bind(text), { status: REFUSED, event: undefined }, JSON.stringify(text));
        });

        it('keeps every bind the column stores', async function () {
            for(const text of STORED){
                const { status, event } = await bind(text);
                assert.strictEqual(status, 'valid', JSON.stringify(text));
                assert.strictEqual(event[0].contract_index, text);
            }
        });

        it('keeps an unbind, which never stores the field, and every earlier refusal', async function () {
            const { status, event } = await bind(LOOSE[0], '1', LIVE);
            assert.strictEqual(status, 'valid');
            assert.strictEqual(event[0].contract_index, 40);
            assert.strictEqual((await bind(LOOSE[0], '', LIVE)).status, 'invalid: ACTION_CLASS (already bound)');
        });
    });
}
