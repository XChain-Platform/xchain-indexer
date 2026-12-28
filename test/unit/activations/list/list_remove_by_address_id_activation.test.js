/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData } = require('../../../fixtures/mocks');
const { stubGate } = require('../../../helpers/gate_modules.js');
const { SOURCE, makeListContext } = require('../../actions/contract/list.test/helpers/list_context.js');

const REMOVE_KEY = 'list_remove_by_address_id_activation.LIST_REMOVE_BY_ADDRESS_ID_ACTIVATION';
const REF_KEY = 'list_address_ref_activation.LIST_ADDRESS_REF_ACTIVATION';
const LOWER = 'bcrt1qe6l04hhwjg98fmggptdm0cemj6lm7hhwzahaul';
const STORED = 'bcrt1qE6l04hhwjg98fmggptdm0cemj6lm7hhwzahaul';

function setup(armed){
    const { indexer, handler } = makeListContext();
    stubGate(sinon, REMOVE_KEY, armed);
    stubGate(sinon, REF_KEY, true);
    indexer.indexerDb.getListType.resolves(2);
    indexer.indexerDb.getList.resolves([STORED]);
    indexer.indexerDb.getAddressId.callsFake(async item =>
        item === STORED || item === LOWER ? 7 : null);
    indexer.indexerDb.resolveAddressRef.callsFake(async item => item === '^7' ? STORED : item);
    return { indexer, handler };
}

function editData(){
    return createBaseData({ ACTION: 'LIST', ACTION_INDEX: 80, BLOCK_INDEX: 200,
        FORMAT: 1, SOURCE });
}

describe('LIST removal by address id activation @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    for(const [label, item] of [['stored spelling', STORED], ['normalized spelling', LOWER], ['address reference', '^7']]){
        it('removes a member by ' + label + ' when armed', async function () {
            const { indexer, handler } = setup(true);
            const data = editData();
            await handler.parse(['1', '2', '5', '', item], data, null);
            assert.strictEqual(data.STATUS, 'valid');
            sinon.assert.notCalled(indexer.indexerDb.createListItem);
            sinon.assert.calledWith(indexer.indexerDb.createListEdit, data, STORED, 'valid');
        });
    }

    it('keeps the stored malformed spelling invalid below the activation', async function () {
        const { indexer, handler } = setup(false);
        const data = editData();
        await handler.parse(['1', '2', '5', '', STORED], data, null);
        sinon.assert.calledWith(indexer.indexerDb.createListEdit,
            data, STORED, 'invalid: ADDRESS (format)');
        sinon.assert.calledWith(indexer.indexerDb.createListItem, data, STORED);
    });

    it('does not create an id for a malformed non-member', async function () {
        const { indexer, handler } = setup(true);
        const data = editData();
        await handler.parse(['1', '2', '5', '', 'not-an-address'], data, null);
        sinon.assert.calledWith(indexer.indexerDb.createListEdit,
            data, 'not-an-address', 'invalid: ADDRESS (format)');
        sinon.assert.notCalled(indexer.indexerDb.createAddress);
    });

    it('collapses stored and normalized spellings to one removal', async function () {
        const { indexer, handler } = setup(true);
        const data = editData();
        await handler.parse(['1', '2', '5', '', STORED, LOWER], data, null);
        sinon.assert.calledOnce(indexer.indexerDb.createListEdit);
        sinon.assert.calledWithExactly(indexer.indexerDb.createListEdit, data, STORED, 'valid');
    });
});
