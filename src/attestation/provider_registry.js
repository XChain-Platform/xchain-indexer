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
 * XChain Indexer - Provider Registry
 *
 * The consensus-authoritative allow-list of attestation providers the indexer
 * uses to validate ATTEST v0 (request) actions: provider_id known, redundancy
 * in the allowed list, payload within max, deadline within window. Structural
 * validation only; the hub side does the actual fetch and consensus.
 *
 * Effective set = built-in DEFAULTS (`http_get`, `llm`) overlaid with an optional
 * config block (`config.ATTESTATION.PROVIDERS`). The effective map feeds consensus
 * (VM deadline caps, attest deadlines, the provider stake floor) but the block sits
 * outside CONSENSUS_CONFIG_PIN, so the indexer refuses to boot with one
 * (XChainIndexer/runtime_config.js) and every running node resolves DEFAULTS. The
 * constructor argument stays as the seam the unit tests drive.
 *
 * A fully dynamic on-chain governance load (reading ATTESTATION_PROVIDER:{id}
 * configs whose activation is block-anchored, like the llm approved_models
 * ladder, spec §16 Phase 6) is deferred: it needs a deterministic,
 * block-anchored config read so a mid-history provider change replays
 * identically. Until that lands, a provider change ships as a DEFAULTS edit in a
 * coordinated release.
 *
 ********************************************************************/

const pmsh = require('./providerMinStakeHistory.js');

const PROVIDERS = {
    http_get: {
        provider_id:            'http_get',
        version:                1,
        consensus_strategy:     'byte_equality',
        max_request_bytes:      2048,
        max_response_bytes:     32768,
        allowed_redundancy:     [1, 3, 5],
        // GENESIS provider stake floor. Consensus input at/above
        // STAKE_WEIGHTED_QUORUM: the responsible-set derivation drops staking
        // sources whose aggregate weight is below it. MUST equal xchain-hub
        // ProviderRegistry DEFAULTS.http_get.min_stake_xchain, which seeds the
        // hub's block-0 history entry; the two are the same genesis value read
        // from two codebases, and a silent edit to one forks the responsible set.
        // Governance changes are block-anchored, never an edit here: see
        // providerMinStakeHistory.js.
        min_stake_xchain:       '10000',
        deadline_window_blocks: 100
    },
    // Hub performs the actual LLM API call and consensus judgment; this entry
    // only sets the structural bounds the indexer checks.
    llm: {
        provider_id:            'llm',
        version:                1,
        consensus_strategy:     'judge_model',
        max_request_bytes:      8192,
        max_response_bytes:     16384,
        allowed_redundancy:     [1, 3, 5],
        // Higher than http_get by design: serving an llm attestation is a costlier,
        // more subjective judgment, so it is priced at a higher stake bar. Mirrors
        // xchain-hub ProviderRegistry DEFAULTS.llm.min_stake_xchain.
        min_stake_xchain:       '25000',
        deadline_window_blocks: 20
    }
};

// Build the effective provider map: built-in DEFAULTS overlaid with an optional
// governance/operator config block. Each config entry fully REPLACES the matching
// default (rather than field-merging) so a config-registered provider is a complete,
// self-describing definition and a partial override can never leave a stale default
// field silently in force. Non-object config values are ignored (fail toward the
// safe DEFAULTS). Absent/empty config -> a shallow copy of DEFAULTS, so mutating one
// registry instance can never bleed into another or into the module-level DEFAULTS.
function buildEffectiveProviders(config) {
    let effective = {};
    for (let id of Object.keys(PROVIDERS)) effective[id] = PROVIDERS[id];
    let overlay = config && config.ATTESTATION && config.ATTESTATION.PROVIDERS;
    if (overlay && typeof overlay === 'object') {
        for (let id of Object.keys(overlay)) {
            let def = overlay[id];
            if (def && typeof def === 'object') effective[id] = def;
        }
    }
    return effective;
}

class ProviderRegistry {

    // config (optional): the coin config object; ATTESTATION.PROVIDERS overlays the
    // built-in DEFAULTS. Called with no args (module-level deadline-window snapshots,
    // tests) it resolves to DEFAULTS unchanged.
    constructor(config) {
        this.providers = buildEffectiveProviders(config);
    }

    // The provider ids an ATTESTATION.PROVIDERS block would add or replace: its
    // object-valued entries, the same rule buildEffectiveProviders applies.
    static overlayIds(config) {
        let overlay = config && config.ATTESTATION && config.ATTESTATION.PROVIDERS;
        if (!overlay || typeof overlay !== 'object') return [];
        return Object.keys(overlay).filter(id => overlay[id] && typeof overlay[id] === 'object');
    }

    // Whether a provider id is known and currently enabled
    isKnown(providerId) {
        return Object.prototype.hasOwnProperty.call(this.providers, providerId);
    }

    // Get the full provider definition, or null
    getProvider(providerId) {
        return this.providers[providerId] || null;
    }

    // The provider's min_stake_xchain floor effective AT `blockIndex` on `network`:
    // the genesis value from this registry's effective provider map, moved by any
    // block-anchored governance activation in providerMinStakeHistory.js (empty on
    // every network today). Mirror of xchain-hub
    // ProviderRegistry.getMinStake(providerId, blockIndex).
    //
    // Returns a decimal STRING, or null for an unknown provider or a definition
    // carrying no usable floor (which an operator ATTESTATION.PROVIDERS overlay can
    // produce: an overlay entry REPLACES the default wholesale, so one that omits
    // min_stake_xchain leaves the provider floorless). A CONSENSUS caller must treat
    // null as fail-closed and return an EMPTY responsible set rather than substitute
    // 0: substituting would let a node with a thin overlay admit validators the rest
    // of the federation excludes, which is precisely the fork the floor is anchored
    // to prevent.
    //
    // `override` is the operator/test escape hatch documented in
    // providerMinStakeHistory.historyFor; production callers pass nothing.
    getMinStake(providerId, blockIndex, network, override) {
        let p = this.providers[providerId];
        if (!p) return null;
        return pmsh.providerMinStakeAt(providerId, blockIndex, network, p.min_stake_xchain, override);
    }

    // Check whether a redundancy value is allowed for this provider
    isRedundancyAllowed(providerId, redundancy) {
        let p = this.providers[providerId];
        if (!p) return false;
        return Array.isArray(p.allowed_redundancy) && p.allowed_redundancy.indexOf(Number(redundancy)) !== -1;
    }

    // Validate a payload size against the provider's max_request_bytes
    isPayloadSizeAllowed(providerId, payloadByteLength) {
        let p = this.providers[providerId];
        if (!p) return false;
        return Number(payloadByteLength) <= Number(p.max_request_bytes);
    }

    // Validate a deadline against the provider's deadline_window_blocks.
    // Caller passes (currentBlock, deadlineBlock); checks 0 < (deadlineBlock - currentBlock) <= window.
    isDeadlineAllowed(providerId, currentBlock, deadlineBlock) {
        let p = this.providers[providerId];
        if (!p) return false;
        let delta = Number(deadlineBlock) - Number(currentBlock);
        return delta > 0 && delta <= Number(p.deadline_window_blocks);
    }

    // List all provider ids known to the registry
    listProviderIds() {
        return Object.keys(this.providers);
    }

    // Map of provider_id -> deadline_window_blocks, for injection into the VM
    // gateway so attestation.request() rejects an over-limit deadlineBlocks at
    // contract call time instead of letting it land on-chain and then fail the
    // structural DEADLINE check here (which fails and rolls back the EXECUTE).
    getDeadlineWindows() {
        let windows = {};
        for (let id of Object.keys(this.providers))
            windows[id] = Number(this.providers[id].deadline_window_blocks);
        return windows;
    }

    // Map of provider_id -> max_request_bytes, injected into the VM gateway so
    // an oversized request fails at contract call time under the mirrored gate.
    getRequestByteLimits() {
        let limits = {};
        for (let id of Object.keys(this.providers))
            limits[id] = Number(this.providers[id].max_request_bytes);
        return limits;
    }
}

// The shipped provider table rides ON the exported class rather than alongside it,
// so the module keeps one export shape while every existing reader stays byte-correct:
// the hub's cross-repo stake-floor gate and the e2e rollcall-gates suite both read
// `require(provider_registry.js).PROVIDERS`, and the export below IS this class object.
ProviderRegistry.PROVIDERS = PROVIDERS;

module.exports = ProviderRegistry;
