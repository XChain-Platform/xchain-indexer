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
 * Signs STAKE and DELEGATE wires with a real signing-key proof so seeded
 * fixtures pass the indexer's KEY_PROOF check. The message comes from the
 * indexer's own builder, so a fixture and the validator never drift apart.
 *
 ********************************************************************/

'use strict';

const crypto = require('crypto');
const { buildKeyProofMessage } = require('../../src/consensus/key_proof/index.js');

const PKCS8_SEED_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

// Wrap a key object with its raw lowercase 64-hex public key.
function wrapKey(privateKey) {
    const der = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
    return { privateKey, pubHex: Buffer.from(der.subarray(-32)).toString('hex') };
}

// Build an Ed25519 key, deterministic when a seed byte (0-255) is given.
function keyProofKey(seedByte) {
    if (seedByte === undefined) return wrapKey(crypto.generateKeyPairSync('ed25519').privateKey);
    const der = Buffer.concat([PKCS8_SEED_PREFIX, Buffer.alloc(32, seedByte)]);
    return wrapKey(crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }));
}

// Resolve the network and coin the indexer under test reads from its env.
function chainOf(opts) {
    return {
        network: (opts && opts.network) || process.env.INDEXER_NETWORK || 'regtest',
        coin:    (opts && opts.coin)    || process.env.INDEXER_COIN    || 'BTC',
    };
}

// Sign the KEY_PROOF for one action; target and tick bind contract-scoped wires.
function signKeyProof(key, source, action, version, opts) {
    const { network, coin } = chainOf(opts);
    const target = opts && opts.target !== undefined ? opts.target : undefined;
    const message = buildKeyProofMessage(network, coin, source, action, version,
        target, target !== undefined ? opts.tick : undefined);
    return crypto.sign(null, Buffer.from(message, 'utf8'), key.privateKey).toString('hex');
}

// STAKE v1: STAKE|1|AMOUNT|SIGNING_PUBKEY|KEY_PROOF.
function stakeV1Wire(key, source, amount, opts) {
    return ['STAKE', '1', String(amount), key.pubHex,
        signKeyProof(key, source, 'STAKE', 1, opts)].join('|');
}

// STAKE v3: STAKE|3|AMOUNT|SIGNING_PUBKEY|TARGET_CONTRACT_INDEX|TICK|KEY_PROOF.
function stakeV3Wire(key, source, amount, target, tick, opts) {
    const proof = signKeyProof(key, source, 'STAKE', 3, { ...opts, target, tick });
    return ['STAKE', '3', String(amount), key.pubHex, String(target), tick, proof].join('|');
}

// DELEGATE v0: DELEGATE|0|SIGNING_PUBKEY|KEY_PROOF.
function delegateV0Wire(key, source, opts) {
    return ['DELEGATE', '0', key.pubHex, signKeyProof(key, source, 'DELEGATE', 0, opts)].join('|');
}

// DELEGATE v1: DELEGATE|1|SIGNING_PUBKEY|TARGET_CONTRACT_INDEX|TICK|KEY_PROOF.
function delegateV1Wire(key, source, target, tick, opts) {
    const proof = signKeyProof(key, source, 'DELEGATE', 1, { ...opts, target, tick });
    return ['DELEGATE', '1', key.pubHex, String(target), tick, proof].join('|');
}

module.exports = {
    keyProofKey, signKeyProof, stakeV1Wire, stakeV3Wire, delegateV0Wire, delegateV1Wire,
};
