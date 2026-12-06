/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 **********************************************************************
 *
 * The ATTEST response canonical, in both eras
 * (the legacy era and the response-mirror era).
 *
 * The legacy canonical is five fields concatenated with NO separator:
 *
 *     request_id || provider_id || sha256hex(body) || status || meta
 *
 * That is safe only because of an accident of ordering. request_id and the body
 * hash are fixed-width hex, provider_id and status are drawn from closed
 * vocabularies, and `meta` is free-form provider text - but `meta` is LAST, so
 * nothing follows it that its own bytes could be mistaken for.
 *
 * The mirror era appends `effective_time`, and appending anything after a
 * free-form trailing field is exactly what that accident was protecting.
 * Concatenated bare, `meta="X" effective=1234` and `meta="X1" effective=234`
 * produce identical bytes, so one honest quorum's signatures would validate
 * against two different effective times. The verifier does not parse the
 * canonical; it REBUILDS it from a row it does not trust, so a hub could pick
 * whichever of those readings it liked and move the block the callback fires at.
 * Not a fork (every node reads the same row and agrees), but a producer-chosen
 * shift in a value the whole point of the design is to take away from producers.
 *
 * Two things together make the encoding injective, and neither is sufficient
 * alone:
 *
 *   1. A '|' separator before the appended field.
 *   2. A CANONICAL INTEGER SPELLING requirement on effective_time: digits only,
 *      no sign, no leading zeros, no whitespace, no exponent. This is the same
 *      guard the cross-chain relay applies to its own signed integers
 *      (lib/canonical_int.js), and for the same reason: '0120' and '120' are one
 *      number and two byte strings, so a value that round-trips through
 *      Number() and back can strand a row nobody can re-derive.
 *
 * With both, `meta + '|' + effective` has exactly one reading: no alternative
 * split can put a '|' inside the digit run, and a longer digit run would have to
 * start with a digit that is really part of meta, which would leave the true
 * effective_time non-canonically spelled.
 *
 * ERA SELECTION IS THE CALLER'S JOB, and it is keyed on the REQUEST's own block
 * through the attest_response_mirror_activation registry row. Passing a null effectiveTime
 * yields the legacy string byte for byte, so a from-genesis replay of historical
 * blocks is unchanged. The two eras can never share a signature, because the
 * canonical they sign differs.
 *
 * The EQUIV header wrapper is deliberately NOT applied here. It is a per-repo
 * module with its own flag day, and both callers already wrap this string in it
 * when it is active; folding it in would give this twin two reasons to change.
 *
 * BYTE-TWIN of xchain-hub/src/attestation/attest_response_canonical.js. A one-sided edit
 * makes every mirror-era signature fail to verify, which presents as a dead
 * federation rather than as a missing feature, so the twin is test-pinned.
 *
 * THE ADMISSION ERA (the time-keyed mirror barrier family). The hub
 * appends one more field AFTER the twin's bytes and BEFORE the EQUIV wrapper: the
 * row's per-chain admission map, '|' plus `CODE:digits` in ASCII order, era-keyed
 * on the REQUEST's own block through the mirror-admission producer activation
 * (AttestationConsensus.buildCanonical). The hub keeps this twin a pure function
 * of the response fields and appends that field in the caller; the indexer's
 * caller (attest_response_verify.js) is the verify-side twin of that builder and
 * gets the same field here, keyed on the same block, from the mirrored row's own
 * admit_block_btc column. A caller that passes no `requestBlock` is not
 * admission-aware and gets the bytes above unchanged, which is what keeps this
 * function output-identical to the hub copy over every input the twin suite
 * drives. The field is appended only when this node reads the request's era as
 * armed and the row carries a map; both mixed cells (an admission-era row with
 * no map, a legacy-era row handed one) keep the legacy bytes without throwing,
 * as the hub does, and a signature over other bytes simply fails to verify.
 *
 ********************************************************************/

'use strict';

// Zero-require module; the encoder and the era gate are the same twin the hub signs with.
const { admissionCanonicalField, isAdmissionEra, encodeAdmitBlocks } = require('./gates/mirror_admission_gate.js');

// The label the hub's builder hands the era gate, kept identical so the two call shapes match.
const ADMISSION_FIELD_LABEL = 'AttestationConsensus';

// Separates the appended mirror-era field from the free-form `meta` that precedes
// it. Never appears between the five legacy fields: adding one there would change
// historical bytes.
const MIRROR_FIELD_SEPARATOR = '|';

// True when `v` is spelled the one way this canonical accepts: a non-negative
// integer in decimal, no sign, no leading zeros (except "0" itself), no
// whitespace, no exponent, no fractional part.
//
// Deliberately a STRING test, not a numeric one. Number('0120') === 120 is the
// coercion that hides the problem: two byte strings that a verifier rebuilding
// from a row cannot tell apart, one of which no honest signer produced.
function isCanonicalIntSpelling(v){
    // One test, applied to the STRING the canonical would actually carry. Typing the
    // number branch separately is the trap: Number.isInteger(1e21) is true and 1e21 >= 0,
    // but String(1e21) is '1e+21', so a value that passed would then be concatenated in a
    // spelling no counterpart could rebuild. The hub happens to be protected by the
    // follower's upper bound; the indexer verifies STORED rows against no such bound, and
    // the two must not disagree about what is spellable.
    if(typeof v !== 'number' && typeof v !== 'string') return false;
    if(typeof v === 'number' && !Number.isInteger(v)) return false;
    return /^(0|[1-9][0-9]*)$/.test(String(v));
}

// Build the raw canonical string for an ATTEST response.
//
// `effectiveTime` null or undefined selects the LEGACY era and returns the
// historical five-field concatenation byte for byte. Any other value selects the
// mirror era and MUST be a canonical integer spelling; a value that is not throws
// rather than silently producing bytes no counterpart can rebuild. Throwing is
// the right failure here on both sides: a leader that cannot spell its own
// effective time must not propose, and a verifier handed an unspellable one must
// treat the row as unverifiable, which it does by skipping it.
//
// Three OPTIONAL keys select the admission era, and they are read only together:
// `requestBlock` (the request's own block, the era key), `network` (the other half
// of the activation key) and `admitBlocks` (the row's admission map, or null for a
// legacy row). `requestBlock` undefined means the caller is not admission-aware and
// the bytes are exactly the two-era form above; with it present the admission field
// is appended after the effective time, the hub's own position, when the era gate
// reads the request's block as armed and a map is present. The two mixed cells (an
// admission-era row with no map, a legacy-era row handed one) keep those legacy
// bytes without throwing, so a version seam surfaces as an ordinary signature
// mismatch. Only a map that cannot be spelled canonically still throws.
function buildResponseCanonicalRaw(fields){
    let raw = String(fields.requestId)
            + String(fields.providerId)
            + String(fields.responseHash)
            + String(fields.status)
            + String(fields.meta || '');
    let et = fields.effectiveTime;
    if(et !== null && et !== undefined){
        if(!isCanonicalIntSpelling(et))
            throw new Error('attest response canonical: effective_time is not a canonical integer spelling: ' + JSON.stringify(et));
        raw += MIRROR_FIELD_SEPARATOR + String(et);
    }
    if(fields.requestBlock === undefined) return raw;
    let map = (fields.admitBlocks === undefined) ? null : fields.admitBlocks;
    let tail = admissionCanonicalField(ADMISSION_FIELD_LABEL, fields.network, fields.requestBlock, map);
    if(fields.forceAdmission === true && !isAdmissionEra(fields.network, fields.requestBlock))
        tail = MIRROR_FIELD_SEPARATOR + encodeAdmitBlocks(map);
    return raw + tail;
}

module.exports = {
    MIRROR_FIELD_SEPARATOR,
    isCanonicalIntSpelling,
    buildResponseCanonicalRaw
};
