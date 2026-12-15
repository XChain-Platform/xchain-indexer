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
 *
 * XChain Platform - Consensus Config Pin
 *
 * Pin each network and coin to the sha256 of its consensus-critical subset.
 * Verify bundled coin files at boot and fail closed on mismatch.
 * Serve the hashes through the hub for consumer transport checks.
 * Arm mainnet in the 1.0.x re-cut by operator ruling 2026-12-06.
 * Keep testnet and regtest pinned to their shipped coin definitions.
 *
 * Assert each pin equals consensusHash(coin, network) for shipped coin files.
 * Update the matching pin whenever a consensus value changes.
 *
 ********************************************************************/
module.exports = {
    CONSENSUS_CONFIG_PIN: {
        // Arm mainnet in the 1.0.x re-cut by operator ruling 2026-12-06.
        // REGENERATED 2026-12-14: BTC and DOGE firstBlock moved to the fresh
        // mainnet snapshot heights by operator ruling; LTC is unchanged.
        mainnet: {
            BTC:  'f97de4b7ca87d17e79e9939db124141afb519ad410de334e928f00b33c657599',
            LTC:  '3d3d4b3820199d4398b53eb239be552acd281dff678cda0d88acf3932af2076e',
            DOGE: 'cc17780ec1622557abe5a83c68a0046957e64c59d6636afe82bd307f7ed42e75',
        },

        // REGENERATED 2026-07-28: folding `wireFormat` into
        // consensusSubset() changes every hash by construction. Every service that
        // bundles these must ship the SAME new values in one wave; a straggler
        // fail-closes on verifyConsensusPin() rather than forking, which is the
        // designed behavior but halts that node until it is updated.
        //
        // BTC REGENERATED 2026-07-31: minStandardTxNonWitnessSize 65 -> 82,
        // the relay-policy floor Bitcoin Core actually enforces. It lives in the `net`
        // block, which consensusSubset() hashes whole, so a pure policy correction
        // still moves the pin and still needs the one-wave rollout above. LTC and DOGE
        // are unchanged and re-verified against the canonical files.
        //
        // REGENERATED 2026-08-06: folding `firstBlock` into
        // consensusSubset() changes every hash by construction, same one-wave rollout
        // rule as the wireFormat fold above.
        //
        // REGENERATED 2026-08-10 (fresh testnet genesis, operator): testnet
        // `firstBlock` moved to just under the live tip on all three chains
        // (BTC 138000 -> 147500, LTC 4765000 -> 4855000, DOGE 64800000 -> 67815000),
        // wiping the old testnet chain state. firstBlock is in consensusSubset, so
        // all three testnet hashes move and the one-wave rule above applies in full.
        // Regtest and mainnet are untouched, and their hashes were re-verified
        // against the canonical files as unchanged by this edit.
        //
        // REGENERATED 2026-08-24 (fresh testnet genesis, operator): testnet
        // `firstBlock` moved to just under the live tip on all three chains
        // (BTC 147500 -> 149700, LTC 4855000 -> 4862500, DOGE 67815000 -> 67847500)
        // so the public testnet announces with zero pre-announcement test actions.
        // Same one-wave rule as every regeneration above. Regtest and mainnet are
        // untouched and were re-verified as unchanged by this edit.
        // REGENERATED 2026-09-01: GAS_SCHEDULE gains SWEEP_BASE,
        // SWEEP_PER_ITEM, CALLBACK_BASE and CALLBACK_PER_RECIPIENT, the unified prices
        // SWEEP and CALLBACK move onto at the UNIFIED_FEES_SWEEP_CALLBACK flag day
        // (mainnet armed at genesis since the genesis arm; testnet armed
        // 2026-10-01T00:00:00Z; regtest genesis-active). GAS_SCHEDULE is hashed whole by
        // consensusSubset(), so ADDING a key moves every hash regardless of which
        // networks have the flag armed, and the same one-wave rollout rule as every
        // regeneration above applies in full: every service bundling these must ship
        // the new values together, and a straggler fail-closes on verifyConsensusPin()
        // at boot rather than forking.
        // REGENERATED 2026-09-12 (XChain bridge, base and token): every network
        // block gains the ADDRESS.BRIDGE_<COIN> escrow roles (two per coin, one per
        // other chain) and GAS_SCHEDULE gains XBRIDGE_BASE. consensusSubset() hashes
        // the address map and the gas schedule WHOLE, so both edits move every hash by
        // construction regardless of where XCHAIN_BRIDGE_ACTIVATION stands, and the
        // same one-wave rollout rule as every regeneration above applies in full: every
        // service bundling these ships the new values together, and a straggler
        // fail-closes on verifyConsensusPin() at boot rather than forking. The escrow
        // addresses themselves are inert until the activation (nothing credits them
        // below it), so no pre-activation block hash moves; the pin moves because the
        // BUNDLE changed, which is exactly what the pin is for.
        // REGENERATED 2026-09-30: GAS_SCHEDULE gains LIST_SHARE,
        // LIST_SHARED_EDIT_BASE and LIST_SHARED_EDIT_PER_ITEM. The schedule is
        // hashed whole, so every coin and network hash moves even though nothing
        // charges these keys below LIST_SHARE_ACTIVATION. Every vendoring service
        // must ship the new pins in one wave.
        // REGENERATED 2026-10-01: ORACLE_MAX_PRICE_AGE_HOURLY_SECONDS joins the
        // consensus subset. Every hash moves even though the 4500-second fee-gate
        // bound is inert below ORACLE_PRICE_AGE_HOURLY_ACTIVATION. Every vendoring
        // service must ship the new pins in one wave.
        testnet: {
            BTC:  '3e0083d555399e54eff2670a0ea5e8d76c8935d3e7423451c1221ae698386b5a',
            LTC:  'd9c315b36adf5ab8bd6831ccc59a2a01124df70ba9fc8141662ec682285251e8',
            DOGE: '82c6bc814e3de4a1e023d008457b7186c5a6ac142c85be9bf0a18f2d5989fd72',
        },

        regtest: {
            BTC:  'ad800ecb8d28448f9d39743bd3a28e6aac121d0e9add30743ee1dcbbf694af86',
            LTC:  '16dd43ca2299880704e076e5f7c262eae6b5e32823ad49c9748c33f014f44c36',
            DOGE: 'd7bd53f527d961f1cf0cfc7de725d61e625975f7086532976c777a04c08988f6',
        },
    },
};
