// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const { listShareSlashable } = require('../../../../../src/actions/slash/resolve_slot.js');
const gateRegistry = require('../../../../../src/consensus/gate_registry.js');

const GATE = 'list_share_producer_activation.LIST_SHARE_PRODUCER_ACTIVATION';

const prefix = ['EQUIV', 'XLISTSHARE', 'id', '0', '', ''].join('|');
const message = (field) => prefix + ['XLISTSHARE', 'id', field, 'DOGE'].join('|');

describe('SLASH list-share producer gate @regression', function () {
    it('accepts a regtest list-share at the genesis activation height', function () {
        assert.strictEqual(listShareSlashable(message('0'), prefix, 'regtest'), true);
    });

    it('rejects list-shares below the testnet producer height and below the registered mainnet height', function () {
        // v0.21.1 arms the testnet producer at 154777; mainnet is read from the registry.
        assert.strictEqual(listShareSlashable(message('154776'), prefix, 'testnet'), false);
        assert.strictEqual(listShareSlashable(message('154777'), prefix, 'testnet'), true);
        const mainnet = gateRegistry.get(GATE).mainnet;
        assert.strictEqual(listShareSlashable(message('9999999998'), prefix, 'mainnet'), 9999999998 >= mainnet);
        assert.strictEqual(listShareSlashable(message(String(mainnet - 1)), prefix, 'mainnet'), false);
        assert.strictEqual(listShareSlashable(message(String(mainnet)), prefix, 'mainnet'), true);
    });

    it('rejects a non-numeric snapshot block', function () {
        assert.strictEqual(listShareSlashable(message('x1'), prefix, 'regtest'), false);
    });

    it('rejects content missing the snapshot-block field', function () {
        assert.strictEqual(listShareSlashable(prefix + 'XLISTSHARE|id', prefix, 'regtest'), false);
    });

    it('rejects a message outside the expected EQUIV prefix', function () {
        assert.strictEqual(listShareSlashable('XLISTSHARE|id|0', prefix, 'regtest'), false);
    });

    it('rejects a non-string message', function () {
        assert.strictEqual(listShareSlashable(null, prefix, 'regtest'), false);
    });
});
