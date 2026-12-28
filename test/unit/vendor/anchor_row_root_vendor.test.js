'use strict';

// Copyright (c) 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { siblingCheckout, skipOrFail } = require('../../helpers/sibling_checkout.js');

const fixturePath = path.resolve(__dirname, '../../fixtures/anchor_row_root.json');
const authorityPath = path.resolve(__dirname,
    '../../../../xchain-documentation/protocol/test-vectors/anchor_row_root.json');
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

describe('vendored archive row-root vectors', function () {
    it('carries rows, leaves, roots and proofs', function () {
        assert.ok(Array.isArray(fixture.rows) && fixture.rows.length > 0);
        assert.strictEqual(fixture.leaves.length, fixture.rows.length);
        assert.ok(fixture.roots && typeof fixture.roots === 'object');
        assert.ok(fixture.proofs && typeof fixture.proofs === 'object');
    });

    it('is byte-identical to the documentation authority when available', function () {
        const verdict = siblingCheckout(__dirname, authorityPath);
        if (!verdict.usable) return skipOrFail(this, verdict,
            'the indexer archive row-root vectors byte-identity guard');
        assert.deepStrictEqual(fs.readFileSync(fixturePath), fs.readFileSync(authorityPath),
            'archive row-root vectors drifted; edit the documentation authority and re-vendor every copy');
    });
});
