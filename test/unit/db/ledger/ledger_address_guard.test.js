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
 * test/unit/db/ledger/ledger_address_guard.test.js
 *
 * A credit must never be written for an address that resolved to no id. A shared
 * suppressIndexIdCreation flag left set made createAddress return null for a new
 * address; the MINT credit then landed with a NULL address_id while supply rose, and
 * the block failed the supply sanity check on every retry. The block loop now clears
 * the flag as each block opens, and createLedgerChangeRecord refuses such a row.
 */

'use strict';

process.env.INDEXER_COIN    = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon  = require('sinon');

const { makeDb }   = require('../db_queries.test/helpers/db_stub');
const blockParse   = require('../../../../src/XChainIndexer/block_parse.js');
const { rethrowIfInfraFault } = require('../../../../src/consensus/fault_guard.js');

const FRESH   = 'bcrt1qfreshmintaddress0000000000000000000000';
const TICK_ID = 11;
const NEW_ID  = 501;

afterEach(function () {
    sinon.restore();
});

// A real Database whose index_addresses and ledger tables are small in-memory maps, so
// createAddress and createLedgerChangeRecord run their own code against them.
function ledgerDb() {
    const db = makeDb();
    const addresses = new Map();
    const writes = [];
    sinon.stub(db, 'beginTransaction').callsFake(async function () {
        db.transactionConnection = {};
    });
    sinon.stub(db, 'createTicker').resolves(TICK_ID);
    sinon.stub(db, 'getNextAddressId').resolves(NEW_ID);
    sinon.stub(db, 'maybeApplyPendingRewards').resolves();
    sinon.stub(db, 'getTokenDecimalPrecision').resolves(8);
    sinon.stub(db, 'smtTickName').resolves('XCHAIN');
    sinon.stub(db, 'smtAddressName').callsFake(async () => FRESH);
    sinon.stub(db, 'doQuery').callsFake(async function (sql, args) {
        if (/^SELECT id FROM index_addresses WHERE `address`=\?/.test(sql))
            return addresses.has(args[0]) ? [{ id: addresses.get(args[0]) }] : [];
        if (/^INSERT IGNORE INTO index_addresses/.test(sql)) {
            if (!addresses.has(args[1])) addresses.set(args[1], args[0]);
            return [];
        }
        if (/INSERT INTO\s+credits/.test(sql)) writes.push(args);
        return [];
    });
    return { db, addresses, writes };
}

// The address_id each ledger INSERT was handed: (amount, action_index, address_id, tick_id).
function insertedAddressIds(writes) {
    return writes.map((args) => args[2]);
}

describe('ledger address guard @regression @tier1', function () {
    it('opening a block clears a suppression flag left set, so a fresh MINT address is credited', async function () {
        const { db, addresses, writes } = ledgerDb();
        db.suppressIndexIdCreation = true;

        await blockParse.openBlockTransaction.call({ indexerDb: db, config: db.config }, 100);
        assert.strictEqual(db.suppressIndexIdCreation, false, 'the block opens with id creation on');

        const data = { ACTION_INDEX: 7, SOURCE: FRESH, TICK: 'XCHAIN', AMOUNT: '100' };
        await db.util.processTransactionLedgerChanges(db, data, [['XCHAIN', '100', FRESH]], []);

        assert.strictEqual(addresses.get(FRESH), NEW_ID, 'the fresh address got its id');
        assert.strictEqual(writes.length, 1, 'one credit row written');
        assert.deepStrictEqual(insertedAddressIds(writes), [NEW_ID], 'the credit carries the new address id');
        const byTick = db._balanceDelta.get(NEW_ID);
        assert.ok(byTick, 'the balance delta is keyed on the new address');
        assert.strictEqual(String(byTick.get(TICK_ID)), '100');
    });

    it('refuses a credit whose non-null address resolved to no id, and writes nothing', async function () {
        const { db, writes } = ledgerDb();
        db.blockIndex = 100;
        db._balanceDelta = new Map();
        sinon.stub(db, 'createAddress').resolves(null);

        let caught = null;
        await assert.rejects(
            () => db.createLedgerChangeRecord('credits', 7, 'XCHAIN', '100', FRESH),
            (e) => { caught = e; return e.code === 'LEDGER_ADDRESS_UNRESOLVED' && e.message.includes(FRESH); });
        assert.strictEqual(writes.length, 0);
        assert.strictEqual(db._balanceDelta.size, 0);
        assert.throws(() => rethrowIfInfraFault(caught), (e) => e === caught,
            'a swallowing catch re-throws it, so the block halts instead of recording a verdict');
    });

    it('still writes a null-address row for a null address and for the strings createAddress never interns', async function () {
        for (const address of [null, '^999999', 'bcrt1q\u{1F600}']) {
            const { db, writes } = ledgerDb();
            db.blockIndex = 100;
            db._balanceDelta = new Map();
            sinon.stub(db, 'createAddress').resolves(null);
            await db.createLedgerChangeRecord('credits', 7, 'XCHAIN', '0', address);
            assert.strictEqual(writes.length, 1, String(address));
            sinon.restore();
        }
    });
});
