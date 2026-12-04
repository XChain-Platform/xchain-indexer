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

// The decoder and the indexer must read one crafted transaction the same way. Every DISPENSER
// format the local indexer's handler registers is driven, with each spelling of its VERSION
// token, through the indexer's real block-loop entry and through the sibling decoder's real
// registration methods. A spelling the indexer settles as valid that the decoder does not
// mirror opens a dispenser the decoder never watches: buyers pay and nothing dispenses. Every
// format of every dispatched action is also driven through the decoder's capture and
// registration walk with hostile field text, which must never throw out of the block.

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');
const sinon  = require('sinon');

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const { DISPATCHED_ACTIONS } = require('../../../src/actions/actions_class/dispatch.js');
const { buildWorld, runWire } = require('./helpers/hostile_world.js');
const { declaredFormats, HOSTILE } = require('./helpers/wire_vectors.js');
const { deepestBaseline, wireOf } = require('./helpers/baseline_search.js');
const { withLineCap } = require('./helpers/line_cap.js');

const DECODER_ROOT = process.env.XCHAIN_DECODER_DIR || path.join(__dirname, '..', '..', '..', '..', 'xchain-decoder');
const REQUIRE_SIBLINGS = process.env.XCHAIN_REQUIRE_SIBLINGS === '1';
const DECODER_MODULES = {
    capture: path.join(DECODER_ROOT, 'src', 'protocol', 'batch_sub_command_capture.js'),
    dispenser: path.join(DECODER_ROOT, 'src', 'XChainDecoder', 'dispenser_registration.js'),
    decoder: path.join(DECODER_ROOT, 'src', 'XChainDecoder.js'),
    networks: path.join(DECODER_ROOT, 'src', 'chain', 'crypto_networks.js'),
};
let decoderModules = null;

// The BTC chain under every activation state: all armed, the mainnet tip, and testnet history.
const PROFILES = ['regtest', 'mainnet', 'testnet_history'];

// Disagreements still open, each with its reason. The indexer refuses a non-canonical VERSION
// token behind an activation that is armed only on regtest, so below it the indexer settles
// these spellings while the decoder's integer parse skips them.
const OPEN = [
    { re: /^DISPENSER v0 VERSION \[("0"|'0'|)\] /, profiles: ['mainnet', 'testnet_history'],
      why: 'the canonical VERSION activation is unarmed on mainnet and testnet' },
];

function spellings(version){
    const v = String(version);
    const out = [v, '"' + v + '"', '\'' + v + '\'', ' ' + v, v + ' ', '0' + v, '+' + v, v + '.0', '0x' + v, v + 'e0', '\t' + v];
    return v === '0' ? [''].concat(out) : out;
}

// The decoder modules this test drives, not only its checkout directory.
function siblingOrSkip(ctx){
    const needed = Object.values(DECODER_MODULES);
    if(needed.every((f) => fs.existsSync(f))){
        if(!decoderModules){
            const { captureCommands } = require(DECODER_MODULES.capture);
            const { dispenserCommandPrefixFor, collectDispenserCreates, dispenserEditExtension } =
                require(DECODER_MODULES.dispenser);
            decoderModules = {
                captureCommands,
                dispenserCommandPrefixFor,
                collectDispenserCreates,
                dispenserEditExtension,
                XChainDecoder: require(DECODER_MODULES.decoder),
                CryptoNetworks: require(DECODER_MODULES.networks),
            };
        }
        return true;
    }
    if(REQUIRE_SIBLINGS) throw new Error('XCHAIN_REQUIRE_SIBLINGS=1 but sibling decoder modules not found under: ' + DECODER_ROOT);
    ctx.skip();
    return false;
}

function indexerSide(){
    return { sinon, DISPATCHED_ACTIONS, buildWorld, runWire, declaredFormats, HOSTILE, deepestBaseline, wireOf };
}

// The real decoder methods over the profile's chain, with the chain fields the decoder's own
// network registry gives it and no node or database attached.
function decoderFor(world){
    const { XChainDecoder, CryptoNetworks } = decoderModules;
    const name = { BTC: 'bitcoin', DOGE: 'dogecoin', LTC: 'litecoin' }[world.profile.coin] + '-' + world.profile.network;
    const decoder = Object.create(XChainDecoder.prototype);
    Object.assign(decoder, { consensusNetwork: world.profile.network, coinTick: CryptoNetworks.getCoinTick(name),
        expirationFeeDefaultDays: CryptoNetworks.getExpirationFeeDefaultDays(name), parseErrors: 0 });
    return decoder;
}

// Whether the decoder mirrors this wire as the format the indexer applied, or null where the
// decoder deliberately mirrors nothing for that format.
function decoderMirrors(decoder, version, wire, world){
    const { captureCommands, dispenserCommandPrefixFor, collectDispenserCreates, dispenserEditExtension } = decoderModules;
    const block = { timestamp: world.profile.time };
    const prefix = dispenserCommandPrefixFor.call(decoder, block);
    const commands = captureCommands(wire, world.profile.network, block.timestamp);
    if(String(version) === '0')
        return collectDispenserCreates.call(decoder, commands, prefix, { source: world.source }, block, 'a'.repeat(64), 1).length > 0;
    if(String(version) === '2')
        return dispenserEditExtension.call(decoder, wire, prefix, { source: world.source }, block) !== null;
    return null;
}

async function agreementFor(side, profile){
    const world = side.buildWorld(profile);
    const decoder = decoderFor(world);
    const out = { disagree: [], compared: 0 }; let seq = 700000;
    const run = (data) => side.runWire(world, data, null, seq++);
    try {
        for(const f of side.declaredFormats(world.actions, side.DISPATCHED_ACTIONS).filter((x) => x.action === 'DISPENSER')){
            const base = await side.deepestBaseline(world, f, run);
            if(base.status !== 'valid') continue;
            // Each VERSION spelling on the full wire, and the canonical one with each run of
            // trailing optional fields left off, the shape a wallet emits for defaults.
            const wires = spellings(f.version).map((s) => [s, side.wireOf(f.action, base.values, 0, s)])
                .concat(base.values.map((_, n) => ['canonical, ' + n + ' fields', side.wireOf(f.action, base.values.slice(0, n))]).slice(2));
            for(const [spelling, wire] of wires){
                const r = await run(wire);
                const mirrored = decoderMirrors(decoder, f.version, wire, world);
                if(r.status !== 'valid' || mirrored === null) continue;
                out.compared++;
                if(!mirrored) out.disagree.push('DISPENSER v' + f.version + ' VERSION [' + spelling + '] indexer valid, decoder skips');
            }
        }
    } finally {
        await world.actions.shutdown();
        side.sinon.restore();
    }
    return out;
}

// Every format of every dispatched action, each slot replaced by each hostile value, through
// the decoder's capture and dispenser registration walk.
function hostileDecoderDrive(side, world){
    const { captureCommands, dispenserCommandPrefixFor, collectDispenserCreates, dispenserEditExtension } = decoderModules;
    const decoder = decoderFor(world);
    const block = { timestamp: world.profile.time };
    const prefix = dispenserCommandPrefixFor.call(decoder, block);
    const halts = []; let driven = 0;
    for(const f of side.declaredFormats(world.actions, side.DISPATCHED_ACTIONS)){
        const values = f.fields.map((field, i) => (i === 0 ? String(f.version) : '1'));
        for(let slot = 0; slot < values.length; slot++){
            for(const [name, value] of Object.entries(side.HOSTILE)){
                const wire = side.wireOf(f.action, values, slot, value);
                try {
                    const commands = captureCommands(wire, world.profile.network, block.timestamp);
                    collectDispenserCreates.call(decoder, commands, prefix, { source: world.source }, block, 'b'.repeat(64), 2);
                    for(const c of commands) dispenserEditExtension.call(decoder, c, prefix, { source: world.source }, block);
                    driven++;
                } catch(e){
                    halts.push(f.action + ' v' + f.version + ' ' + f.fields[slot] + ' ' + name + ' throws: ' + String(e.message).slice(0, 120));
                }
            }
        }
    }
    return { halts, driven };
}

describe('security pattern: decoder and indexer read one crafted transaction alike @regression', function(){
    this.timeout(300000);
    const matched = new Set(); const ran = new Set();

    for(const profile of PROFILES){
        it('every DISPENSER VERSION spelling the indexer settles is mirrored by the decoder (' + profile + ')', async function(){
            if(!siblingOrSkip(this)) return;
            const result = await withLineCap(() => agreementFor(indexerSide(), profile));
            ran.add(profile);
            assert.ok(result.compared > 0, 'no DISPENSER spelling settled valid, so nothing was compared');
            OPEN.forEach((o, i) => { if(result.disagree.some((t) => o.re.test(t) && o.profiles.includes(profile))) matched.add(i); });
            const unexpected = result.disagree.filter((t) => !OPEN.some((o) => o.re.test(t) && o.profiles.includes(profile)));
            assert.deepStrictEqual(unexpected, [], 'the decoder misses a dispenser the indexer opens');
        });
    }

    it('every open disagreement still reproduces', function(){
        if(ran.size !== PROFILES.length) this.skip();
        assert.deepStrictEqual(OPEN.filter((o, i) => !matched.has(i)).map((o) => o.why), [], 'fixed now; drop its OPEN entry');
    });

    it('no hostile field of any registered format throws out of the decoder walk', async function(){
        if(!siblingOrSkip(this)) return;
        const side = indexerSide();
        const world = side.buildWorld('regtest');
        try {
            // The decoder logs a refused field verbatim; the cap keeps each line short (helpers/line_cap.js).
            const { halts, driven } = await withLineCap(() => hostileDecoderDrive(side, world));
            assert.ok(driven > 1000, 'decoder walks driven: ' + driven);
            assert.deepStrictEqual(halts, [], 'a crafted transaction halts the decoder');
        } finally {
            await world.actions.shutdown();
            side.sinon.restore();
        }
    });
});
