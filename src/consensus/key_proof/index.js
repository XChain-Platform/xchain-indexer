/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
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
 * Signing-key ownership proofs shared by STAKE and DELEGATE.
 *
 ********************************************************************/

'use strict';

const ed25519 = require('../ed25519.js');
const gateRegistry = require('../gate_registry.js');

const KEY_PROOF_GATE = 'stake_key_proof_activation.STAKE_KEY_PROOF_ACTIVATION';

function buildKeyProofMessage(network, coin, source, action, version, targetContractIndex, tick) {
    const fields = ['XCHAIN-KEY-PROOF', '1', network, coin, source, action, String(version)];
    if(targetContractIndex !== undefined && targetContractIndex !== null)
        fields.push(String(targetContractIndex), String(tick));
    return fields.join('|');
}

function validateKeyProof(config, data, action, version, keyProof, error, targetContractIndex, tick) {
    if(error) return error;
    if(!gateRegistry.activeAt(KEY_PROOF_GATE, config['NETWORK'], data['COIN'], data['BLOCK_INDEX'], null))
        return error;
    if(keyProof === undefined || keyProof === null || keyProof === '')
        return 'invalid: KEY_PROOF (required)';
    const signature = String(keyProof);
    if(!/^[0-9a-f]{128}$/.test(signature))
        return 'invalid: KEY_PROOF (bad signature)';
    const message = buildKeyProofMessage(config['NETWORK'], data['COIN'], data['SOURCE'], action,
        version, targetContractIndex, tick);
    if(!ed25519.verify(message, signature, String(data['SIGNING_PUBKEY'])))
        return 'invalid: KEY_PROOF (bad signature)';
    return error;
}

module.exports = { KEY_PROOF_GATE, buildKeyProofMessage, validateKeyProof };
