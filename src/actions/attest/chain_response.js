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
 * XChain Indexer - ATTEST handler part
 *
 * ATTEST v7: a signed response carried by its binding BTC transaction.
 *
 * Installed onto Attest.prototype by actions/attest/index.js.
 *
 ********************************************************************/

'use strict';

const { decodeAdmitBlocks } = require('../../consensus/gates/mirror_admission_gate.js');
const { ATTEST_CHAIN_BODY_MAX_BYTES } = require('./constants.js');

function readChainResponseWire(params, error){
    let requestId          = params[1];
    let providerId         = params[2];
    let responsePayloadB64 = String(params[3] || '');
    let responseBodyBytes;
    try { responseBodyBytes = Buffer.from(responsePayloadB64, 'base64'); }
    catch(_) { responseBodyBytes = Buffer.alloc(0); }
    let responsePayload = responseBodyBytes.toString('utf8');
    let responseStatus  = params[4];
    let meta            = params[5];
    let effectiveTime   = params[6];
    let admitBlocks     = decodeAdmitBlocks(params[7]);

    if(!error && (!requestId || !/^[0-9a-fA-F]{64}$/.test(String(requestId))))
        error = 'invalid: REQUEST_ID (format)';
    if(!error && this.util.isNull(providerId))
        error = 'invalid: PROVIDER_ID (required)';
    if(!error && String(responseStatus) !== 'ok')
        error = 'invalid: STATUS (ATTEST v7 requires ok)';
    if(!error && !/^(0|[1-9][0-9]*)$/.test(String(effectiveTime)))
        error = 'invalid: EFFECTIVE_TIME is not a canonical integer spelling';
    if(!error && admitBlocks === null)
        error = 'invalid: ADMIT_BLOCKS (non-canonical)';
    if(!error && responseBodyBytes.length > ATTEST_CHAIN_BODY_MAX_BYTES)
        error = 'invalid: RESPONSE_PAYLOAD exceeds ' + ATTEST_CHAIN_BODY_MAX_BYTES + '-byte chain cap';

    let requestIdRaw = (requestId == null) ? requestId : String(requestId);
    if(requestId != null) requestId = String(requestId).toLowerCase();

    return { requestId, requestIdRaw, providerId, responsePayload,
        responseBodyBytes, responseStatus, meta, effectiveTime, admitBlocks,
        forceAdmission: true, error };
}

function readChainResponseSigs(params, error){
    let sigs = [];
    if(!error){
        try {
            let sigCount = parseInt(params[8]);
            if(!Number.isFinite(sigCount) || sigCount < 1)
                throw new Error('invalid SIG_COUNT');
            for(let i = 0; i < sigCount; i++){
                let pubkey = params[9 + 2 * i];
                let sig    = params[9 + 2 * i + 1];
                if(!pubkey || !sig) throw new Error('missing sig data at index ' + i);
                if(!/^[0-9a-fA-F]{64}$/.test(pubkey))
                    throw new Error('invalid pubkey format at index ' + i);
                if(!/^[0-9a-fA-F]{128}$/.test(sig))
                    throw new Error('invalid sig format at index ' + i);
                sigs.push({ pubkey: pubkey.toLowerCase(), sig: sig.toLowerCase() });
            }
        } catch(e){
            if(!error) error = 'invalid: ' + e.message;
        }
    }
    return { sigs, error };
}

module.exports = {
    async parseChainResponse(params, data, error){
        let wire = readChainResponseWire.call(this, params, error);
        let parsed = readChainResponseSigs(params, wire.error);
        return await this.applyParsedChainResponse(wire, parsed.sigs, data, parsed.error, 7);
    }
};
