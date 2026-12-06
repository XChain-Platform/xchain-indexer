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
 **********************************************************************/

'use strict';

process.env.INDEXER_COIN    = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon  = require('sinon');

const gateRegistry = require('../../../../src/consensus/gate_registry');
const betValidate = require('../../../../src/actions/bet/validate');
const { createBaseData, createTokenInfo } = require('../../../fixtures/mocks');
const {
    makeDispenserInfo, OWNER_ADDR, BLOCK_TIME, freshDispenseSuite
} = require('../../actions/market/dispense.test/helpers/dispense_suite.js');

const ADDRESS_IDENTITY_POLICY_KEY = 'address_identity_policy_activation.ADDRESS_IDENTITY_POLICY_ACTIVATION';
const LOWER = 'bcrt1qe6l04hhwjg98fmggptdm0cemj6lm7hhwzahaul';
const PLANTED = LOWER.toUpperCase();
const STORED_ID = 42;
const OWNER_ID = 7;
const REFUSED_SOURCE = 'invalid: SOURCE (not authorized)';

// Stand in for the collated index_addresses lookup: both spellings of LOWER share one row.
function storedIdentity(address){
    if(String(address).toLowerCase() === LOWER) return STORED_ID;
    return address === OWNER_ADDR ? OWNER_ID : null;
}

function pinIdentityGate(armed){
    sinon.stub(gateRegistry, 'activeAt').callThrough()
        .withArgs(ADDRESS_IDENTITY_POLICY_KEY).returns(armed);
}

// Serve list 60 as one stored item whose spelling was planted before the buyer's own.
function serveLists(db, listed=[PLANTED], ids=[STORED_ID]){
    db.getList = sinon.stub().callsFake(async (id) => (Number(id) === 60 ? listed : [OWNER_ADDR]));
    db.getListItemIds = sinon.stub().callsFake(async (id) => (Number(id) === 60 ? ids : [OWNER_ID]));
    db.getAddressId = sinon.stub().callsFake(async (address) => storedIdentity(address));
}

// Run one DISPENSE from LOWER through the real handler and return the written status.
async function dispenseStatus(armed, { tokenLists={}, dispenserLists={}, getTokenLists=null, withOwner=false }={}){
    pinIdentityGate(armed);
    const { indexer, dispense } = freshDispenseSuite();
    const db = indexer.indexerDb;
    const priced = getTokenLists ? { GET_TICK: 'PAYTOK', GET_COIN: 'BTC' } : {};
    db.getDispenserInfo.resolves(makeDispenserInfo({ ...priced, ...dispenserLists }));
    db.getTokenInfo.withArgs('JDOG', sinon.match.any, sinon.match.any)
        .resolves(createTokenInfo({ TICK: 'JDOG', TICK_ID: 10, ALLOW_LIST: null, BLOCK_LIST: null, ...tokenLists }));
    db.getTokenInfo.withArgs('PAYTOK', sinon.match.any, sinon.match.any)
        .resolves(createTokenInfo({ TICK: 'PAYTOK', TICK_ID: 20, ALLOW_LIST: null, BLOCK_LIST: null, ...getTokenLists }));
    serveLists(db, withOwner ? [PLANTED, OWNER_ADDR] : [PLANTED], withOwner ? [STORED_ID, OWNER_ID] : [STORED_ID]);
    const data = createBaseData({ ACTION: 'DISPENSE', SOURCE: LOWER, COIN_AMOUNT: '0.01', BLOCK_TIME });
    await dispense.parse([], data, false);
    return { status: db.createDispense.firstCall.args[0]['STATUS'], db };
}

afterEach(function () { sinon.restore(); });

describe('DISPENSE token and dispenser lists by stored address identity @regression @tier1', function () {
    it('refuses a buyer whose GIVE_TOKEN block-list row has a planted spelling when armed', async function () {
        const { status } = await dispenseStatus(true, { tokenLists: { BLOCK_LIST: 60 } });
        assert.strictEqual(status, 'invalid: DESTINATION (GIVE_TOKEN block list)');
    });

    it('keeps the exact-string GIVE_TOKEN block-list verdict while unarmed', async function () {
        const { status, db } = await dispenseStatus(false, { tokenLists: { BLOCK_LIST: 60 } });
        assert.strictEqual(status, 'valid');
        sinon.assert.notCalled(db.getAddressId);
    });

    it('refuses a buyer whose GET_TOKEN block-list row has a planted spelling when armed', async function () {
        const armed = await dispenseStatus(true, { getTokenLists: { BLOCK_LIST: 60 } });
        sinon.restore();
        const unarmed = await dispenseStatus(false, { getTokenLists: { BLOCK_LIST: 60 } });
        assert.strictEqual(armed.status, 'invalid: DESTINATION (GET_TOKEN block list)');
        assert.ok(!String(unarmed.status).includes('GET_TOKEN block list'));
    });

    it('refuses a buyer whose dispenser block-list row has a planted spelling when armed', async function () {
        const { status } = await dispenseStatus(true, { dispenserLists: { BLOCK_LIST: '60' } });
        assert.strictEqual(status, 'invalid: DESTINATION (DISPENSER block list)');
    });

    it('admits a buyer whose GIVE_TOKEN allow-list row has a planted spelling when armed', async function () {
        const armed = await dispenseStatus(true, { tokenLists: { ALLOW_LIST: 60 }, withOwner: true });
        sinon.restore();
        const unarmed = await dispenseStatus(false, { tokenLists: { ALLOW_LIST: 60 }, withOwner: true });
        assert.strictEqual(armed.status, 'valid');
        assert.strictEqual(unarmed.status, 'invalid: DESTINATION (GIVE_TOKEN allow list)');
    });

    it('reads no address identity when the dispense touches no list', async function () {
        const { status, db } = await dispenseStatus(true);
        assert.strictEqual(status, 'valid');
        sinon.assert.notCalled(db.getAddressId);
        sinon.assert.notCalled(db.getListItemIds);
    });
});

// Run BET place gating for SOURCE against a feed whose list 60 holds the planted spelling.
async function placeGating(armed, source, lists){
    pinIdentityGate(armed);
    const db = { isActionAllowed: sinon.stub().resolves(true) };
    serveLists(db);
    const config = { NETWORK: 'regtest', COIN: 'BTC' };
    const util = { isNull: (value) => value === null || value === undefined || value === '' };
    return betValidate.validatePlaceGating.call(
        { config, util, indexerDb: db },
        { SOURCE: source, BLOCK_INDEX: 100 }, 2,
        { TICK: 'TEST', ALLOW_LIST: null, BLOCK_LIST: null, ...lists }, null);
}

describe('BET feed lists by stored address identity @regression @tier1', function () {
    it('refuses a bettor whose feed block-list row has a planted spelling when armed', async function () {
        assert.strictEqual(await placeGating(true, LOWER, { BLOCK_LIST: 60 }), REFUSED_SOURCE);
    });

    it('keeps the exact-string feed block-list verdict while unarmed', async function () {
        assert.strictEqual(await placeGating(false, LOWER, { BLOCK_LIST: 60 }), null);
    });

    it('admits a bettor whose feed allow-list row has a planted spelling when armed', async function () {
        assert.strictEqual(await placeGating(true, LOWER, { ALLOW_LIST: 60 }), null);
        sinon.restore();
        assert.strictEqual(await placeGating(false, LOWER, { ALLOW_LIST: 60 }), REFUSED_SOURCE);
    });

    it('still refuses a different address that only an unrelated row matches', async function () {
        assert.strictEqual(await placeGating(true, OWNER_ADDR, { ALLOW_LIST: 60 }), REFUSED_SOURCE);
        sinon.restore();
        assert.strictEqual(await placeGating(true, 'bcrt1qunrelated', { BLOCK_LIST: 60 }), null);
    });
});
