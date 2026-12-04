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

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { stubGate } = require('../../../../helpers/gate_modules.js');
const { DEST, makeHandler, makeData } = require('./helpers/xbridge_context.js');

const KEY = 'bridge_tick_hardening_activation.BRIDGE_TICK_HARDENING_ACTIVATION';

describe('XBRIDGE action handler @regression @tier3', function () {
    afterEach(function () { sinon.restore(); });

    it('refuses a v3 caret tick before token and balance reads after activation', async function () {
        const { handler, indexerDb } = makeHandler();
        const data = makeData(3, 'BTC');
        await handler.parse(['3', '^7', 'DOGE', DEST, '1', ''], data, null);
        assert.strictEqual(data['STATUS'], 'invalid: TICK (reference not allowed)');
        assert.strictEqual(indexerDb.getTokenInfo.callCount, 0);
        assert.strictEqual(indexerDb.getAddressBalances.callCount, 0);
    });

    it('preserves the historical caret path below activation', async function () {
        stubGate(sinon, KEY, false);
        const { handler, indexerDb } = makeHandler();
        const data = makeData(3, 'BTC');
        await handler.parse(['3', '^7', 'DOGE', DEST, '1', ''], data, null);
        assert.notStrictEqual(data['STATUS'], 'invalid: TICK (reference not allowed)');
        assert.strictEqual(indexerDb.getTokenInfo.callCount, 1);
    });
});
