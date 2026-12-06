// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.


'use strict';

const crypto = require('crypto');
const zlib = require('zlib');
const gates = require('../../../consensus/gate_registry');
const KEY = 'archive_body_digest_activation.ARCHIVE_BODY_DIGEST_ACTIVATION';

function bodyDigestActive(network, snapshotBlock){
    return gates.activeAt(KEY, network, 'BTC', Number(snapshotBlock), null);
}

function bodyDigestGateReason(archive, network, snapshotBlock){
    if(archive.BODY_SHA256 != null && !bodyDigestActive(network, snapshotBlock))
        return 'invalid: BODY_SHA256 (not active)';
    return null;
}

function bodyDigestMatches(b64, digest){
    if(digest == null) return true;
    try {
        const json = zlib.gunzipSync(Buffer.from(String(b64), 'base64url'),
            { maxOutputLength: 16 * 1024 * 1024 }).toString('utf8');
        return crypto.createHash('sha256').update(json, 'utf8').digest('hex') === digest;
    } catch(e){
        return false;
    }
}

module.exports = { bodyDigestActive, bodyDigestGateReason, bodyDigestMatches };
