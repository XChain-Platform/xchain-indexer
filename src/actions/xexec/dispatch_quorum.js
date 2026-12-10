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
 * XChain Platform Action - XEXEC : dispatch quorum
 *
 * The cross_chain signature check over a mirrored dispatch row, against the
 * capability snapshot used to sign its snapshot_block. Called with the XEXEC
 * handler as `this` (see ../xexec.js), whose canonical() it verifies over.
 *
 ********************************************************************/

'use strict';

const swq     = require('../../consensus/stake_weighted_quorum.js');
const srb     = require('../../consensus/snapshot_reorg_buffer.js');
const gateRegistry = require('../../consensus/gate_registry.js');
const { collectValidSigners, parseSignatureList } = require('../cross_settle/quorum.js');

// Burial requires this dispatch gate and the helper's SNAPSHOT_BURIAL_ACTIVATION,
// both evaluated at the BTC-anchored declared snapshot height.
function dispatchSnapshotBlock(snapshotBlock, network, coin){
    if(coin !== 'BTC' || !gateRegistry.activeAt(
        'dispatch_quorum.DISPATCH_SNAPSHOT_BURIAL_ACTIVATION', network, coin, snapshotBlock, null))
        return snapshotBlock;
    // BTC derives local stake history. DOGE/LTC mirrors already contain the
    // buried set under the declared label, so subtracting there buries twice.
    return srb.buriedSnapshotBlock(snapshotBlock, network);
}

// Verify the cross_chain quorum over the dispatch canonical.
// Stake-weighted (source-deduped 3·Σ>2·S) at/above STAKE_WEIGHTED_QUORUM
// (BTC snapshot_block + network), else legacy 2f+1 signer count. Returns
//   { synced:false }                            - capability snapshot not mirrored yet (defer)
//   { synced:true, quorumMet, N, validSigners } - snapshot present; quorum verdict
// The caller owns what a verdict means for the block (defer, record a refusal,
// or run the call), so this reads no state and writes none.
async function verifyDispatchQuorum(c){
    let snapshotBlock = Number(c.snapshot_block);
    let resolveBlock = dispatchSnapshotBlock(snapshotBlock, c.network, this.config['COIN']);
    let weighted = swq.isStakeWeightedQuorumActive(snapshotBlock, c.network);
    let validators = weighted
        ? await this.indexerDb.getStakeWeightsByCapability('cross_chain', resolveBlock)
        : await this.indexerDb.getValidatorsByCapability('cross_chain', resolveBlock);
    let materializedN = (validators && validators.length) ? validators.length : 0;
    let N = weighted
        ? materializedN
        : await this.indexerDb.getActiveCapabilityCount('cross_chain', resolveBlock);
    if(materializedN === 0 || N === 0)
        return { synced: false, quorumMet: false, N: 0, validSigners: [], weighted };

    let sigs = parseSignatureList(c.validator_signatures);
    let canonical = this.canonical(c);
    let validSigners = collectValidSigners(validators, sigs, canonical);
    let quorumMet = weighted
        ? swq.meetsStakeThreshold(validators, validSigners)
        : (validSigners.length >= ((N <= 1) ? 1 : Math.max(2 * Math.floor((N - 1) / 3) + 1, Math.ceil((N + 1) / 2))));
    return { synced: true, quorumMet, N, validSigners, weighted };
}

module.exports = { verifyDispatchQuorum };
