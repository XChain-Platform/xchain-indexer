'use strict';

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

// Per-repo coin-registry conformance guard. The coin registry (BTC/LTC/DOGE +
// index.js + consensus_pin.js) is CONSENSUS-CRITICAL and vendored byte-identically
// from canonical xchain-hub/src/coins into 10 consumer repos. Until now the
// pin==consensusHash conformance test lived only in xchain-hub's suite and the
// byte-identity drift check only in the aggregate bin/ci-all.sh, so a
// consumer-only edit (coin file + consensus_pin.js changed together in one repo)
// passed that repo's own CI while forking from the canonical hub. This guard
// runs in THIS repo's own suite and asserts BOTH:
//   1. CONFORMANCE - the vendored pin equals the vendored files' consensusHash
//      (catches a pin/coin edit that was not made in lockstep).
//   2. IDENTITY    - every vendored file is byte-identical to the canonical
//      xchain-hub copy (catches any consumer-only edit, even a consistent one).
// When the sibling xchain-hub checkout is absent (standalone deploy), the
// identity tier skips rather than fails, matching ConsensusPrimitiveConformance;
// set XCHAIN_REQUIRE_SIBLINGS=1 in CI (with the sibling checked out, or
// XCHAIN_HUB_DIR pointed at it) so a missing sibling hard-fails instead of
// green-by-skip.

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');

const coins = require('../../../src/coins');
const { CONSENSUS_CONFIG_PIN } = require('../../../src/coins/consensus_pin.js');
// Decides whether the canonical xchain-hub sibling may be trusted before the identity tier reads it.
const { siblingCheckout, skipOrFail } = require('../../helpers/sibling_checkout.js');

const LOCAL_COINS_DIR = path.join(__dirname, '..', '..', '..', 'src', 'coins');
const HUB_DIR   = process.env.XCHAIN_HUB_DIR || path.join(__dirname, '..', '..', '..', '..', 'xchain-hub');
const CANON_DIR = path.join(HUB_DIR, 'src', 'coins');

// Keep in lockstep with FILES in xchain-hub/bin/sync-coins.sh.
const VENDORED_FILES = ['BTC.js', 'LTC.js', 'DOGE.js', 'index.js', 'consensus_pin.js'];

describe('coin-registry conformance (vendored copy) @regression', function(){

    describe('pin == consensusHash over the vendored files', function(){
        for(const net of coins.NETWORKS){
            const pin = CONSENSUS_CONFIG_PIN[net];
            it(`${net} pins cover every shipped coin`, function(){
                assert.deepStrictEqual(Object.keys(pin), coins.ALLOWED_COINS);
            });
            for(const tick of coins.ALLOWED_COINS){
                it(`${tick}/${net} vendored pin matches the vendored consensusHash`, function(){
                    // Require every coin pinned on an armed network, as the canonical hub pin test does.
                    assert.ok(pin[tick], `${tick}/${net} has no pin on an armed network; every ALLOWED_COINS coin must be pinned`);
                    assert.strictEqual(coins.consensusHash(tick, net), String(pin[tick]).toLowerCase());
                });
            }
        }
        it('verifyConsensusPin passes for every network on the vendored bundle', function(){
            for(const net of coins.NETWORKS)
                assert.deepStrictEqual(coins.verifyConsensusPin(net), { ok: true, skipped: false });
        });

        describe('mainnet boot verification', function(){
            it('accepts the shipped coin files without skipping verification', function(){
                assert.deepStrictEqual(coins.verifyConsensusPin('mainnet'), { ok: true, skipped: false });
            });

            for(const tick of coins.ALLOWED_COINS){
                it(`refuses a tampered ${tick} mainnet consensus subset`, function(){
                    const registryPath = require.resolve('../../../src/coins');
                    const coinPath = require.resolve(`../../../src/coins/${tick}.js`);
                    const savedRegistry = require.cache[registryPath];
                    const savedCoin = require.cache[coinPath];
                    const tampered = JSON.parse(JSON.stringify(savedCoin.exports));
                    tampered.networks.mainnet.firstBlock += 1;

                    try {
                        delete require.cache[registryPath];
                        require.cache[coinPath] = Object.assign({}, savedCoin, { exports: tampered });
                        const bootCoins = require('../../../src/coins');
                        assert.deepStrictEqual(
                            bootCoins.verifyConsensusPin('testnet'),
                            { ok: true, skipped: false },
                            `${tick} mainnet tampering must not affect testnet verification`
                        );
                        assert.throws(
                            () => bootCoins.verifyConsensusPin('mainnet'),
                            new RegExp(`CONSENSUS CONFIG PIN MISMATCH for ${tick}/mainnet`)
                        );
                    } finally {
                        require.cache[registryPath] = savedRegistry;
                        require.cache[coinPath] = savedCoin;
                    }
                });
            }
        });
    });

    describe('byte-identity to canonical xchain-hub/src/coins', function(){
        // Refuses an absent canonical dir and a lane symlink into a live main checkout alike.
        const canonCheckout = siblingCheckout(__dirname, CANON_DIR);

        before(function(){
            if(!canonCheckout.usable)
                return skipOrFail(this, canonCheckout, 'the coin-registry byte-identity guard against xchain-hub/src/coins');
        });

        VENDORED_FILES.forEach(function(f){
            it(f + ' is byte-identical to the canonical xchain-hub copy', function(){
                const local = fs.readFileSync(path.join(LOCAL_COINS_DIR, f), 'utf8');
                const canon = fs.readFileSync(path.join(CANON_DIR, f), 'utf8');
                assert.strictEqual(local, canon,
                    f + ' drifted from canonical xchain-hub/src/coins; run xchain-hub/bin/sync-coins.sh to resync');
            });
        });
    });
});
