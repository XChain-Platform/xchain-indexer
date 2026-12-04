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

const Utility = require('../../../../src/utility.js');
const gateRegistry = require('../../../../src/consensus/gate_registry');
const {
    readTickListPolicy, isAddressAllowedByTickPolicy
} = require('../../../../src/db/database/tick_list_policy');
const { createMockIndexer } = require('../../../fixtures/mocks');
const Send = require('../../../../src/actions/send/index.js');
const {
    SOURCE, DESTINATION, makeActionsCtx, makeData, makeToken, makeBalances
} = require('../../actions/token/send.test/helpers/send_harness.js');

const ADDRESS_IDENTITY_POLICY_KEY = 'address_identity_policy_activation.ADDRESS_IDENTITY_POLICY_ACTIVATION';
const LOWER = 'bcrt1qe6l04hhwjg98fmggptdm0cemj6lm7hhwzahaul';
const UPPER = LOWER.toUpperCase();
const STORED_ID = 42;
const REFUSED = 'invalid: DESTINATION (not authorized)';

// Stand in for the collated index_addresses lookup: both spellings of LOWER share one row.
function storedIdentity(address){
    if(String(address).toLowerCase() === LOWER) return STORED_ID;
    return address === DESTINATION ? 5 : null;
}

function policyDb({ network='regtest', allow=null, block=null }={}){
    const config = { NETWORK: network, COIN: 'BTC' };
    return {
        config,
        util: new Utility(config),
        getTokenInfo: sinon.stub().resolves({ ALLOW_LIST: allow, BLOCK_LIST: block }),
        getList: sinon.stub().resolves([LOWER]),
        getListItemIds: sinon.stub().resolves([STORED_ID]),
        getAddressId: sinon.stub().callsFake(async (address) => storedIdentity(address))
    };
}

afterEach(function () { sinon.restore(); });

describe('tick list policy stored address identity @regression @tier1', function () {
    it('blocks another case spelling of the same stored address when armed', async function () {
        const policy = await readTickListPolicy(policyDb({ block: 9 }), 'TEST', 1);
        assert.strictEqual(await isAddressAllowedByTickPolicy(UPPER, policy), false);
    });

    it('allows another case spelling of the same stored allow-list address when armed', async function () {
        const policy = await readTickListPolicy(policyDb({ allow: 9 }), 'TEST', 1);
        assert.strictEqual(await isAddressAllowedByTickPolicy(UPPER, policy), true);
    });

    it('looks each address up once per policy', async function () {
        const db = policyDb({ block: 9 });
        const policy = await readTickListPolicy(db, 'TEST', 1);
        await isAddressAllowedByTickPolicy(UPPER, policy);
        await isAddressAllowedByTickPolicy(UPPER, policy);
        await isAddressAllowedByTickPolicy(DESTINATION, policy);
        assert.strictEqual(db.getAddressId.callCount, 2);
    });

    it('reads no address identity when the token has no lists', async function () {
        const db = policyDb();
        const policy = await readTickListPolicy(db, 'TEST', 1);
        assert.strictEqual(await isAddressAllowedByTickPolicy(UPPER, policy), true);
        sinon.assert.notCalled(db.getAddressId);
        sinon.assert.notCalled(db.getListItemIds);
    });

    it('keeps missing-row allow and block behavior distinct', async function () {
        const allowedByBlock = await readTickListPolicy(policyDb({ block: 9 }), 'TEST', 1);
        const deniedByAllow = await readTickListPolicy(policyDb({ allow: 9 }), 'TEST', 1);
        assert.strictEqual(await isAddressAllowedByTickPolicy('missing', allowedByBlock), true);
        assert.strictEqual(await isAddressAllowedByTickPolicy('missing', deniedByAllow), false);
    });

    it('preserves exact-string membership while the gate is unarmed', async function () {
        const db = policyDb({ network: 'mainnet', block: 9 });
        const policy = await readTickListPolicy(db, 'TEST', 1);
        assert.strictEqual(await isAddressAllowedByTickPolicy(UPPER, policy), true);
        assert.strictEqual(await isAddressAllowedByTickPolicy(LOWER, policy), false);
        sinon.assert.notCalled(db.getAddressId);
    });
});

// Run a two-leg SEND through the real handler and return each leg's written status.
async function sendLegs(armed){
    sinon.stub(gateRegistry, 'activeAt').callThrough()
        .withArgs(ADDRESS_IDENTITY_POLICY_KEY).returns(armed);
    const indexer = createMockIndexer();
    const db = indexer.indexerDb;
    db.getTokenInfo.resolves(makeToken({ BLOCK_LIST: 9 }));
    db.getList = sinon.stub().resolves([LOWER]);
    db.getListItemIds = sinon.stub().resolves([STORED_ID]);
    db.getAddressId = sinon.stub().callsFake(async (address) => storedIdentity(address));
    db.isActionAllowed.resolves(true);
    db.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
    db.getAddressBalances.resolves(makeBalances(1, 1000));
    db.findMatchingDispensers.resolves([]);
    db.findDispenserSends.resolves([]);
    const written = [];
    db.createSend = sinon.stub().callsFake(async (send) => {
        written.push([send['DESTINATION'], send['STATUS']]);
    });
    await new Send(makeActionsCtx(indexer)).parse(
        ['1', 'TEST', '1', UPPER, '1', DESTINATION, ''], makeData({ FORMAT: 1, SOURCE }), null);
    return written;
}

describe('SEND destination policy by stored address identity @regression @tier1', function () {
    it('refuses an upper-case spelling of a block-listed address when armed', async function () {
        assert.deepStrictEqual(await sendLegs(true), [[UPPER, REFUSED], [DESTINATION, 'valid']]);
    });

    it('keeps the exact-string verdict for the same SEND while unarmed', async function () {
        assert.deepStrictEqual(await sendLegs(false), [[UPPER, 'valid'], [DESTINATION, 'valid']]);
    });
});
