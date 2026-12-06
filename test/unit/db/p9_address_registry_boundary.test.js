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
 *********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('node:assert/strict');
const path = require('node:path');
const sinon = require('sinon');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const gateRegistry = require(path.join(ROOT, 'src', 'consensus', 'gate_registry.js'));
const POLICY_PATH = path.join(ROOT, 'src', 'db', 'database', 'tick_list_policy', 'index.js');
const LIST_PATH = path.join(ROOT, 'src', 'db', 'database', 'tick_list_policy', 'address_list.js');
const LOWER = 'bcrt1qp9registry000000000000000000000000000000';
const UPPER = LOWER.toUpperCase();
const STORED_ID = 42;

function registryMembers() {
    const modules = process.env.P9_ADDRESS_REGISTRY_MODULE
        ? [require(path.resolve(process.env.P9_ADDRESS_REGISTRY_MODULE))]
        : [require(POLICY_PATH), require(LIST_PATH)];
    return modules.flatMap((registry) => Object.entries(registry))
        .filter(([, value]) => typeof value === 'function');
}

function policyDb() {
    return {
        config: { NETWORK: 'regtest', COIN: 'BTC' },
        util: { isNull: (value) => value == null, isNumeric: () => true },
        getTokenInfo: async () => ({ ALLOW_LIST: 9, BLOCK_LIST: null }),
        getList: async () => [LOWER],
        getListItemIds: async () => [STORED_ID],
        getAddressId: async (address) => String(address).toLowerCase() === LOWER ? STORED_ID : null
    };
}

function callPairs(db) {
    const list = [LOWER];
    const map = { [LOWER]: true };
    const policy = { allow: new Set([STORED_ID]), block: null, addressIdentity: true, db, memberIds: new Map() };
    return [
        [[list, LOWER], [list, UPPER], 'array-first'],
        [[map, LOWER], [map, UPPER], 'map-first'],
        [[LOWER, list], [UPPER, list], 'address-first'],
        [[LOWER, policy], [UPPER, policy], 'policy'],
        [[db, LOWER, 100], [db, UPPER, 100], 'database']
    ];
}

async function observedCall(fn, args) {
    try {
        return { ok: true, value: await Reflect.apply(fn, null, args) };
    } catch (_) {
        return { ok: false };
    }
}

async function comparePair(name, fn, leftArgs, rightArgs, label, offenses) {
    const left = await observedCall(fn, leftArgs);
    const right = await observedCall(fn, rightArgs);
    if (!left.ok || !right.ok) return Number(left.ok) + Number(right.ok);
    if (typeof left.value === 'boolean' && typeof right.value === 'boolean' && left.value !== right.value)
        offenses.push(`${name}:${label}`);
    for (const result of [left.value, right.value]) {
        if (!result || typeof result.has !== 'function') continue;
        if (await result.has(LOWER) !== await result.has(UPPER)) offenses.push(`${name}:${label}:matcher`);
    }
    return 2;
}

describe('Pattern 9 address-list production registries', function () {
    beforeEach(function () {
        sinon.stub(gateRegistry, 'activeAt').returns(true);
    });

    afterEach(function () {
        sinon.restore();
    });

    it('drives every exported member with equivalent stored-address spellings', async function () {
        const members = registryMembers();
        assert.ok(members.length >= 4, 'address-list registries are unexpectedly empty');
        const db = policyDb();
        const offenses = [];
        for (const [name, fn] of members) {
            let driven = 0;
            for (const [left, right, label] of callPairs(db))
                driven += await comparePair(name, fn, left, right, label, offenses);
            assert.ok(driven > 0, `${name} was not driven`);
        }
        assert.deepEqual(offenses, []);
    });
});
