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
// The slice of a hub that the hub's own AttestationConsensus and AttestationPublisher
// read while a single validator finalizes one round and renders its wire. It stands in
// for xchain-hub/test/helpers/mockHub.js, which this suite must not require: CI installs
// a sibling with runtime dependencies only, so the hub's test helpers cannot load their
// own sinon there. Every stub comes from this repo's sinon instead.

'use strict';

const sinon        = require('sinon');
const EventEmitter = require('events');

/**
 * Build a hub double for the attestation consensus and publisher constructors.
 *
 * The db only has to exist: a single-validator round reads no named query, so a
 * doQuery stub is enough, and any statement a future round adds fails loudly as
 * "not a function" rather than passing against an empty answer.
 *
 * @param {object} overrides
 * @param {object} overrides.identity    the validator identity the round signs with
 * @param {string} [overrides.network]   the hub's deployment network
 * @returns {object} the hub double, with its peer manager exposed as `_peerManager`
 */
function createAttestMockHub(overrides) {
    const peerManager = new EventEmitter();
    peerManager.broadcast = sinon.stub().returns({ id: 'msg-1' });

    return {
        db:             { doQuery: sinon.stub().resolves([]) },
        network:        overrides.network,
        p2pConfig:      { ...(overrides.p2pConfig || {}) },
        getPeerManager: sinon.stub().returns(peerManager),
        getIdentity:    sinon.stub().returns(overrides.identity),
        _peerManager:   peerManager
    };
}

module.exports = { createAttestMockHub };
