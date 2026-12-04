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
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const Utility = require('../../../src/utility.js');
const ProtocolChanges = require('../../../src/protocol_changes.js');
const bridgeOptIn = require('../../../src/actions/issue/bridge_opt_in.js');
const { stubGate } = require('../../helpers/gate_modules.js');
const { bridgeCopyTickStorable } = require('../../../src/consensus/bridge_settle/copy_tick.js');

const KEY = 'bridge_tick_hardening_activation.BRIDGE_TICK_HARDENING_ACTIVATION';

describe('bridge tick hardening @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    it('stays unarmed on public networks and starts at regtest genesis', function () {
        assert.deepStrictEqual(ProtocolChanges.get(KEY), {
            mainnet: ProtocolChanges.UNARMED,
            'BTC:testnet': ProtocolChanges.UNARMED,
            'LTC:testnet': ProtocolChanges.UNARMED,
            'DOGE:testnet': ProtocolChanges.UNARMED,
            testnet: ProtocolChanges.UNARMED,
            regtest: 0,
        });
    });

    it('recognizes copy names that cannot fit the one-level token namespace', function () {
        assert.strictEqual(bridgeCopyTickStorable('BTC', 'A'.repeat(246), 250), true);
        assert.strictEqual(bridgeCopyTickStorable('BTC', 'A'.repeat(247), 250), false);
        assert.strictEqual(bridgeCopyTickStorable('BTC', 'A.B', 250), false);
    });

    it('refuses an overlong resolved opt-in name only when setting bridge chains', function () {
        const util = new Utility();
        const handler = { util, config: { NETWORK: 'regtest', COIN: 'BTC', MAX_TICK_LENGTH: 250 } };
        const base = { data: { TICK: '^7', BLOCK_INDEX: 1 }, tokenInfo: { TICK: 'A'.repeat(247) },
            format: 7, error: null };
        const set = Object.assign({}, base, { issue: { BRIDGE_CHAINS: 'DOGE' } });
        bridgeOptIn.validateOptInTick.call(handler, set);
        assert.strictEqual(set.error, 'invalid: TICK (too long to bridge)');

        const clear = Object.assign({}, base, { issue: { BRIDGE_CHAINS: '-' }, error: null });
        bridgeOptIn.validateOptInTick.call(handler, clear);
        assert.strictEqual(clear.error, null);
    });

    it('preserves the historical overlong opt-in below activation', function () {
        stubGate(sinon, KEY, false);
        const ctx = { data: { TICK: '^7', BLOCK_INDEX: 1 }, issue: { BRIDGE_CHAINS: 'DOGE' },
            tokenInfo: { TICK: 'A'.repeat(247) }, format: 7, error: null };
        bridgeOptIn.validateOptInTick.call(
            { util: new Utility(), config: { NETWORK: 'regtest', COIN: 'BTC', MAX_TICK_LENGTH: 250 } }, ctx);
        assert.strictEqual(ctx.error, null);
    });
});
