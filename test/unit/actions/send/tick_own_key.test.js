// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// SEND's per-tick memo tables against a TICK spelled like an Object.prototype
// member. The gate is the anchor row root row, armed here through its own
// regtest variable, so the cases run on the registry path the fleet runs.

'use strict';

process.env.INDEXER_COIN    = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');

const gateRegistry = require('../../../../src/consensus/gate_registry.js');
const { ROW_ROOT_GATE } = require('../../../../src/actions/anchor/v3/v3_archive_check.js');
const { TICK_OWN_KEY_ACTIVATION, NO_PACK_MEMBERS, tickOwnKeyActive, tickMemo, inheritedPackListSkipped } =
    require('../../../../src/actions/send/tick_own_key.js');
const { SOURCE, DESTINATION, makeData, makeBalances, useSendHarness } =
    require('../token/send.test/helpers/send_harness.js');

const ENV = 'XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION';
const HEIGHT = 100;
// Inherited members with no positive length: below the activation they skip the per-tick checks.
const BYPASS_TICKS = ['__proto__', 'toString', 'valueOf', 'toLocaleString'];
// Inherited callables with a positive length: on the plain table they reached the pack loop as
// the pack list and threw, so the gated-pack lookup takes them like any other tick at every height.
const THROW_TICKS = ['constructor', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable',
    '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__'];
const HANDOFF = 'invalid: gated token transfer requires key handoff message';
const HONEST = 'TEST';

// Run fn with the regtest arm set to value (undefined clears it), restoring the old value.
function withArm(value, fn) {
    const saved = process.env[ENV];
    if (value === undefined) delete process.env[ENV];
    else process.env[ENV] = value;
    const restore = () => {
        if (saved === undefined) delete process.env[ENV];
        else process.env[ENV] = saved;
    };
    let out;
    try {
        out = fn();
    } catch (e) {
        restore();
        throw e;
    }
    if (out && typeof out.then === 'function')
        return out.finally(restore);
    restore();
    return out;
}

describe('TICK own-key activation @regression @tier1', function () {
    it('is the anchor row root row, active from each chain\'s own height', function () {
        assert.strictEqual(TICK_OWN_KEY_ACTIVATION, ROW_ROOT_GATE);
        const table = gateRegistry.get(ROW_ROOT_GATE);
        for (const network of ['mainnet', 'testnet']) {
            for (const coin of ['BTC', 'LTC', 'DOGE']) {
                const height = table[coin + ':' + network];
                const config = { NETWORK: network, COIN: coin };
                assert.ok(Number.isSafeInteger(height), coin + ':' + network + ' has a height');
                assert.strictEqual(tickOwnKeyActive(config, height - 1), false, coin + ':' + network);
                assert.strictEqual(tickOwnKeyActive(config, height), true, coin + ':' + network);
            }
        }
    });

    it('follows the regtest arm of the anchor row root row', function () {
        const config = { NETWORK: 'regtest', COIN: 'BTC' };
        withArm(undefined, () => {
            assert.strictEqual(tickOwnKeyActive(config, 1e9), false, 'inert without the variable');
        });
        withArm('armed', () => {
            assert.strictEqual(tickOwnKeyActive(config, 0), true, 'armed from genesis');
        });
        withArm(String(HEIGHT), () => {
            assert.strictEqual(tickOwnKeyActive(config, HEIGHT - 1), false);
            assert.strictEqual(tickOwnKeyActive(config, HEIGHT), true);
            assert.strictEqual(gateRegistry.activeAt(ROW_ROOT_GATE, 'regtest', 'BTC', HEIGHT, null), true,
                'the anchor row root row reads the same arm');
        });
    });

    it('sorts every inherited member name by how the plain gated-pack table answers it', function () {
        const names = Object.getOwnPropertyNames(Object.prototype);
        assert.deepStrictEqual(names.slice().sort(), BYPASS_TICKS.concat(THROW_TICKS).sort(),
            'the running engine adds or drops an Object.prototype member');
        assert.deepStrictEqual([...NO_PACK_MEMBERS].sort(), BYPASS_TICKS.slice().sort());
        assert.ok(Object.isFrozen(NO_PACK_MEMBERS));
        for (const tick of BYPASS_TICKS) {
            const member = ({})[tick];
            assert.ok(!((member || []).length > 0), tick + ' reads as no packs on a plain table');
            assert.strictEqual(inheritedPackListSkipped(tick), true, tick);
        }
        for (const tick of THROW_TICKS) {
            const member = ({})[tick];
            assert.strictEqual(typeof member, 'function', tick);
            assert.ok(member.length > 0, tick + ' has a positive length');
            assert.strictEqual(typeof member[Symbol.iterator], 'undefined', tick + ' cannot be iterated');
            assert.strictEqual(inheritedPackListSkipped(tick), false, tick);
        }
        for (const tick of [HONEST, 'CONSTRUCTOR', '^12', ''])
            assert.strictEqual(inheritedPackListSkipped(tick), false, tick);
    });

    it('hands out a plain table below the activation and a null-prototype one at it', function () {
        const config = { NETWORK: 'regtest', COIN: 'BTC' };
        withArm(String(HEIGHT), () => {
            assert.strictEqual(Object.getPrototypeOf(tickMemo(config, HEIGHT - 1)), Object.prototype);
            assert.strictEqual(Object.getPrototypeOf(tickMemo(config, HEIGHT)), null);
        });
        assert.strictEqual(tickOwnKeyActive(null, HEIGHT), false);
    });
});


// The send harness with a fresh funded balance per read (settlement debits the object it was
// handed, and these cases send more than the harness default covers), plus a SEND helper
// that parses under the regtest arm and answers the recorded STATUS.
function useMemoHarness() {
    const h = {};
    useSendHarness((bound) => { h.indexer = bound.indexer; h.handler = bound.handler; });
    beforeEach(function () {
        h.indexer.indexerDb.getAddressBalances.callsFake(async () => makeBalances(1, 1000));
    });
    h.send = async (tick, blockIndex, extra) => {
        const data = makeData(Object.assign({ FORMAT: 0, SOURCE, BLOCK_INDEX: blockIndex }, extra));
        await withArm(String(HEIGHT), () => h.handler.parse(['0', tick, '100', DESTINATION, ''], data, null));
        return data['STATUS'];
    };
    return h;
}

describe('SEND per-tick memo tables @regression @tier1', function () {
    const h = useMemoHarness();
    const send = h.send;

    it('runs on the regtest BTC config the arm applies to', function () {
        assert.strictEqual(h.handler.config['NETWORK'], 'regtest');
        assert.strictEqual(h.handler.config['COIN'], 'BTC');
    });

    it('checks a sleeping token named after a prototype member from the activation', async function () {
        const asleep = BYPASS_TICKS.concat(HONEST);
        h.indexer.indexerDb.isActionAllowed.callsFake(async (address, tick) =>
            !(address === null && asleep.includes(tick)));

        for (const tick of BYPASS_TICKS) {
            assert.strictEqual(await send(tick, HEIGHT - 1), 'valid', tick + ' replayed below the activation');
            assert.strictEqual(await send(tick, HEIGHT), 'invalid: TICK (sleeping)', tick);
        }
        assert.strictEqual(await send(HONEST, HEIGHT - 1), 'invalid: TICK (sleeping)');
        assert.strictEqual(await send(HONEST, HEIGHT), 'invalid: TICK (sleeping)');
    });

    it('checks the SOURCE allow and block lists for such a token from the activation', async function () {
        const barred = BYPASS_TICKS.concat(HONEST);
        h.indexer.indexerDb.isActionAllowed.callsFake(async (address, tick) =>
            !(address === SOURCE && barred.includes(tick)));

        for (const tick of BYPASS_TICKS) {
            assert.strictEqual(await send(tick, HEIGHT - 1), 'valid', tick + ' replayed below the activation');
            assert.strictEqual(await send(tick, HEIGHT), 'invalid: SOURCE (not authorized)', tick);
        }
        assert.strictEqual(await send(HONEST, HEIGHT - 1), 'invalid: SOURCE (not authorized)');
        assert.strictEqual(await send(HONEST, HEIGHT), 'invalid: SOURCE (not authorized)');
    });

    it('reads the gated packs of such a token from the activation', async function () {
        const gated = BYPASS_TICKS.concat(THROW_TICKS, HONEST);
        h.indexer.indexerDb.getGatedPackThresholds.callsFake(async (tick) =>
            gated.includes(tick) ? [{ threshold: null }] : []);

        for (const tick of BYPASS_TICKS) {
            assert.strictEqual(await send(tick, HEIGHT - 1), 'valid', tick + ' replayed below the activation');
            assert.strictEqual(await send(tick, HEIGHT), HANDOFF, tick);
        }
        for (const tick of THROW_TICKS) {
            assert.strictEqual(await send(tick, HEIGHT - 1), HANDOFF, tick + ' below the activation');
            assert.strictEqual(await send(tick, HEIGHT), HANDOFF, tick);
        }
        assert.strictEqual(await send(HONEST, HEIGHT - 1), HANDOFF);
        assert.strictEqual(await send(HONEST, HEIGHT), HANDOFF);
    });
});

describe('SEND gated packs below the own-key activation @regression @tier1', function () {
    const h = useMemoHarness();
    const send = h.send;

    it('parses a SEND of a token named after a callable prototype member below the activation', async function () {
        const honest = await send(HONEST, HEIGHT - 1);
        assert.strictEqual(honest, 'valid');
        for (const tick of THROW_TICKS) {
            assert.strictEqual(await send(tick, HEIGHT - 1), honest, tick + ' below the activation');
            assert.strictEqual(await send(tick, HEIGHT), 'valid', tick);
        }
    });

    it('parses such a SEND below the activation with the regtest row unarmed', async function () {
        for (const tick of THROW_TICKS.concat(BYPASS_TICKS, HONEST)) {
            const data = makeData({ FORMAT: 0, SOURCE, BLOCK_INDEX: HEIGHT });
            await withArm(undefined, () => h.handler.parse(['0', tick, '100', DESTINATION, ''], data, null));
            assert.strictEqual(data['STATUS'], 'valid', tick);
        }
    });

    it('keeps the plain table for an emitted SEND below the activation', async function () {
        for (const tick of THROW_TICKS) {
            await assert.rejects(send(tick, HEIGHT - 1, { IS_EMISSION: true }), /packs is not iterable/,
                tick + ' emitted below the activation');
            assert.strictEqual(await send(tick, HEIGHT, { IS_EMISSION: true }), 'valid', tick);
        }
        for (const tick of BYPASS_TICKS.concat(HONEST))
            assert.strictEqual(await send(tick, HEIGHT - 1, { IS_EMISSION: true }), 'valid', tick);
    });

    it('gives a SEND of an unknown callable member name the verdict any unknown TICK gets', async function () {
        h.indexer.indexerDb.getTokenInfo.resolves(false);
        const unknown = await send('NOSUCHTICK', HEIGHT - 1);
        assert.match(unknown, /^invalid/);
        for (const tick of THROW_TICKS) {
            assert.strictEqual(await send(tick, HEIGHT - 1), unknown, tick + ' below the activation');
            assert.strictEqual(await send(tick, HEIGHT), await send('NOSUCHTICK', HEIGHT), tick);
        }
    });

    it('reads the gated packs of a callable member name and of no other inherited name below the activation', async function () {
        const read = [];
        h.indexer.indexerDb.getGatedPackThresholds.callsFake(async (tick) => { read.push(tick); return []; });
        for (const tick of THROW_TICKS.concat(BYPASS_TICKS, HONEST))
            await send(tick, HEIGHT - 1);
        assert.deepStrictEqual(read, THROW_TICKS.concat(HONEST));
    });

    it('leaves every other open token unchanged on both sides', async function () {
        for (const tick of BYPASS_TICKS.concat(HONEST)) {
            assert.strictEqual(await send(tick, HEIGHT - 1), 'valid', tick + ' below');
            assert.strictEqual(await send(tick, HEIGHT), 'valid', tick + ' at');
        }
    });
});
