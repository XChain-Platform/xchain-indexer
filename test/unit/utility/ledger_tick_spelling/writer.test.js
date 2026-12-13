'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// The shared ledger writer stores one row per (action, address id, tick id), so staged
// legs merge by the ids their spellings resolve to. Below the activation the legacy merge
// by spelling stands.

const assert = require('assert');
const { FOO_ID, GAS_ID, ledgerWorld, held } = require('./helpers/ledger_world.js');

// Mainnet and testnet hold the row unarmed, so testnet reads the legacy writer.
const BELOW = { network: 'testnet' };

async function write(db, credits, debits, escrows){
    await db.util.processTransactionLedgerChanges(db, { ACTION_INDEX: 1 }, credits, debits, escrows);
}

// Record what the writer hands each debit, with the amount as a number.
function recordDebits(db, passThrough){
    const seen = [];
    const createDebit = db.createDebit;
    db.createDebit = async (...args) => {
        seen.push([args[1], Number(args[2]), args[3]]);
        if(passThrough) return createDebit(...args);
    };
    return seen;
}

describe('ledger writer: legs merged by resolved tick id', function () {
    it('merges two legs of one spelling into one debit of their total', async function () {
        const db = ledgerWorld();
        await write(db, [['FOO', '10', 'B'], ['FOO', '1', 'C']], [['FOO', '10', 'S'], ['FOO', '1', 'S']], []);
        assert.deepStrictEqual(held(db, 'debits', 'S', FOO_ID), { rows: 1, amount: 11 });
        assert.strictEqual(held(db, 'credits', 'B', FOO_ID).amount + held(db, 'credits', 'C', FOO_ID).amount, 11);
    });

    for(const second of ['^' + FOO_ID, 'foo']){
        it('merges a FOO leg and a ' + second + ' leg that resolve to one tick into one debit of 11', async function () {
            const db = ledgerWorld();
            await write(db, [['FOO', '10', 'B'], [second, '1', 'C']], [['FOO', '10', 'S'], [second, '1', 'S']], []);
            assert.deepStrictEqual(held(db, 'debits', 'S', FOO_ID), { rows: 1, amount: 11 });
            assert.strictEqual(held(db, 'credits', 'B', FOO_ID).amount + held(db, 'credits', 'C', FOO_ID).amount, 11);
        });

        it('keeps the legacy row handling for FOO and ' + second + ' below the activation', async function () {
            const db = ledgerWorld(BELOW);
            await write(db, [['FOO', '10', 'B'], [second, '1', 'C']], [['FOO', '10', 'S'], [second, '1', 'S']], []);
            assert.deepStrictEqual(held(db, 'debits', 'S', FOO_ID), { rows: 1, amount: 1 });
        });
    }

    it('debits a gas tick principal and the gas fee as one merged debit', async function () {
        const db = ledgerWorld();
        await write(db, [], [['xchain', '50', 'S'], ['XCHAIN', '0.1', 'S']], [['xchain', '50', 'S']]);
        assert.deepStrictEqual(held(db, 'debits', 'S', GAS_ID), { rows: 1, amount: 50.1 });
        assert.deepStrictEqual(held(db, 'escrows', 'S', GAS_ID), { rows: 1, amount: 50 });
    });

    it('keeps the legacy fee row handling below the activation', async function () {
        const db = ledgerWorld(BELOW);
        await write(db, [], [['xchain', '50', 'S'], ['XCHAIN', '0.1', 'S']], [['xchain', '50', 'S']]);
        assert.deepStrictEqual(held(db, 'debits', 'S', GAS_ID), { rows: 1, amount: 0.1 });
    });
});

describe('ledger writer: legs merged by resolved address id', function () {
    it('credits the legs that resolve to one address id as one row of their total', async function () {
        const db = ledgerWorld();
        await write(db, [['FOO', '10', 'Bx'], ['FOO', '1', 'bX']], [['FOO', '11', 'S']], []);
        assert.deepStrictEqual(held(db, 'credits', 'Bx', FOO_ID), { rows: 1, amount: 11 });
    });

    it('keeps the legacy row handling for those legs below the activation', async function () {
        const db = ledgerWorld(BELOW);
        await write(db, [['FOO', '10', 'Bx'], ['FOO', '1', 'bX']], [['FOO', '11', 'S']], []);
        assert.deepStrictEqual(held(db, 'credits', 'Bx', FOO_ID), { rows: 1, amount: 1 });
    });
});

describe('ledger writer: merge order and resolution', function () {
    it('writes each merged leg under its first spellings, in first-seen order', async function () {
        const db = ledgerWorld();
        const seen = recordDebits(db, true);
        await write(db, [], [['foo', '1', 'S'], ['XCHAIN', '2', 'S'], ['FOO', '3', 's'], ['foo', '4', 'T']], []);
        assert.deepStrictEqual(seen, [['foo', 4, 'S'], ['XCHAIN', 2, 'S'], ['foo', 4, 'T']]);
    });

    it('leaves a spelling that resolves to no tick unmerged, as the legacy writer did', async function () {
        const db = ledgerWorld();
        const seen = recordDebits(db, false);
        await write(db, [], [['NOPE', '1', 'S'], ['nope', '2', 'S'], ['NOPE', '3', 'S']], []);
        assert.deepStrictEqual(seen, [['NOPE', 4, 'S'], ['nope', 2, 'S']]);
    });

    it('resolves each staged spelling once however many legs carry it', async function () {
        const counts = [];
        for(const legs of [2, 6]){
            const db = ledgerWorld();
            await write(db, [], Array.from({ length: legs }, (_, i) => ['FOO', '1', 'S' + i]), []);
            counts.push([db.tickerCalls.length, db.addressCalls.length]);
        }
        assert.deepStrictEqual(counts, [[1, 2], [1, 6]]);
    });

    it('interns tick and address spellings in the legacy staging order', async function () {
        const db = ledgerWorld();
        await write(db, [['XCHAIN', '1', 'B']], [['FOO', '1', 'S'], ['foo', '1', 'T']], [['XCHAIN', '1', 'E']]);
        assert.deepStrictEqual([...new Set(db.tickerCalls)], ['FOO', 'foo', 'XCHAIN']);
        assert.deepStrictEqual([...new Set(db.addressCalls)], ['S', 'T', 'B', 'E']);
    });
});
