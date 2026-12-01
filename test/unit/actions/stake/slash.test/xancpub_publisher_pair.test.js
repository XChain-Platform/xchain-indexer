// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// SLASH action handler: the XANCPUB publisher-only pair rule, height-gated by
// SLASH_XANCPUB_PUBLISHER_PAIR.
// Part of the SLASH suite; see ../slash.test.js.

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const path   = require('path');
const sinon  = require('sinon');
const eq    = require('../../../../../src/consensus/equivocation_header.js');
const { buried, params, data, useSlashHarness } = require('./helpers/slash_harness.js');

const GATE = 'SLASH_XANCPUB_PUBLISHER_PAIR';
const ROUND = 'XANCPUB|archive|regtest|7|100';
const content = (pub, amount) => ['XANCPUB', 'anchor_archive', '7', '100', pub, amount].join('|');
const PUB_A = 'aaaa'.repeat(16), PUB_B = 'bbbb'.repeat(16);

let indexer, ctx, handler, offender;
const bind = (h) => { ({ indexer, ctx, handler, offender } = h); };

function pair(contentA, contentB) {
    const msgA = eq.buildEquivCanonical(eq.ENGINE_TAGS.CHECKPOINT, ROUND, 0, contentA);
    const msgB = eq.buildEquivCanonical(eq.ENGINE_TAGS.CHECKPOINT, ROUND, 0, contentB);
    return params('oracle_publish', offender.pubHex, msgA, offender.privateKey, msgB, offender.privateKey);
}
const gateStub = (on) => sinon.stub().callsFake(async (name) => name !== GATE || on);
const PC = require(path.join('..', '..', '..', '..', '..', 'src', 'protocol_changes.js'));
// isEnabled on a fresh class whose decoder reports `blockTime` for every block.
const readGate = (network, height, blockTime = 1900000000) => new PC({ config: { NETWORK: network }, util: {},
    decoderDb: { getBlockTime: async () => blockTime } }).isEnabled(GATE, height);

describe('SLASH action handler: XANCPUB publisher-only pair @regression', function () {
    useSlashHarness(bind);

    it('resolves a publisher-only pair to a slashable slot once the gate is active', async function () {
        ctx.protocolChanges.isEnabled = gateStub(true);
        const d = data();
        await handler.parse(pair(content(PUB_A, '50'), content(PUB_B, '50')), d, null);

        assert.strictEqual(d['STATUS'], 'valid');
        assert.deepStrictEqual(indexer.indexerDb.getValidatorsByCapability.firstCall.args, ['oracle_publish', buried(100)]);
        assert.ok(indexer.indexerDb.slashCapabilityStake.calledOnce);
    });

    it('rejects a pair that differs beyond the publisher once the gate is active', async function () {
        ctx.protocolChanges.isEnabled = gateStub(true);
        const d = data();
        await handler.parse(pair(content(PUB_A, '50'), content(PUB_A, '51')), d, null);

        assert.ok(/differs beyond the publisher/.test(d['STATUS']), 'got ' + d['STATUS']);
        assert.ok(indexer.indexerDb.slashCapabilityStake.notCalled);
    });

    it('rejects a pair with the same publisher once the gate is active', async function () {
        ctx.protocolChanges.isEnabled = gateStub(true);
        const d = data();
        await handler.parse(pair(content(PUB_A, '50') + '|x', content(PUB_A, '50') + '|y'), d, null);

        assert.ok(/differs beyond the publisher/.test(d['STATUS']), 'got ' + d['STATUS']);
    });

    it('keeps legacy handling below the gate: the snapshot block alone decides the slot', async function () {
        ctx.protocolChanges.isEnabled = gateStub(false);
        const d = data();
        await handler.parse(pair(content(PUB_A, '50'), content(PUB_A, '51')), d, null);

        assert.strictEqual(d['STATUS'], 'valid');
        assert.ok(indexer.indexerDb.slashCapabilityStake.calledOnce);
    });

    it('registers the gate with a registry mainnet time, testnet armed, and regtest genesis-active', function () {
        const row = new PC({ config: {}, util: {} }).changes[GATE];
        assert.ok(row, 'gate must be registered');
        assert.strictEqual(row.mainnet_time, PC.get('protocol_changes.changes.' + GATE).mainnet_time);
        assert.ok(Number.isSafeInteger(row.mainnet_time) && row.mainnet_time >= 0);
        assert.strictEqual(row.testnet_time, PC.get('protocol_changes.changes.' + GATE).testnet_time);
        assert.ok(Number.isFinite(row.testnet_time) && row.testnet_time > 1 && row.testnet_time !== PC.UNARMED, 'testnet is armed');
        assert.strictEqual(row.mainnet_block, 0);
        assert.strictEqual(row.regtest_block, 0);
    });
    it('reads the registry on mainnet, active on testnet from the armed time, and active on regtest through isEnabled', async function () {
        const armed = PC.get('protocol_changes.changes.' + GATE).testnet_time;
        const mainnetTime = PC.get('protocol_changes.changes.' + GATE).mainnet_time;
        assert.strictEqual(await readGate('mainnet', 900000), 1900000000 >= mainnetTime);
        assert.strictEqual(await readGate('mainnet', 900000, mainnetTime), true);
        assert.strictEqual(await readGate('testnet', 900000, armed), true);
        assert.strictEqual(await readGate('testnet', 900000, armed - 1), false);
        assert.strictEqual(await readGate('testnet', 1, 1), false);
        assert.strictEqual(await readGate('regtest', 1), true);
    });
});
