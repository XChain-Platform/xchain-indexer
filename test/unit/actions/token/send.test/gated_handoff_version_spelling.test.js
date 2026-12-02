'use strict';

// Copyright © 2025–2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC – https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// Send handler: the gated handoff matches the canonical MESSAGE v2 spelling.
// Part of the Send suite; see ../send.test.js.

process.env.INDEXER_COIN    = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');

const { createMockIndexer } = require('../../../../fixtures/mocks');

const Send = require('../../../../../src/actions/send/index.js');
const { DESTINATION, makeActionsCtx } = require('./helpers/send_harness.js');

const NON_CANONICAL_V2 = ['02', '2.0', '"2"', "'2'", '+2', '2e0', '0x2', ' 2'];

function messageWithVersion(version) {
    return { action: 'MESSAGE', params: [version, 'BTC', DESTINATION, 'ciphertext'] };
}

async function matches(handler, version) {
    return handler.findGatedHandoff(
        { DESTINATION },
        { SIBLING_ACTIONS: [messageWithVersion(version)] });
}

describe('Send handler: gated handoff VERSION spelling @regression @tier1', function () {
    it('accepts literal 2 and rejects other spellings that dispatch as MESSAGE v2', async function () {
        const handler = new Send(makeActionsCtx(createMockIndexer()));

        assert.strictEqual(await matches(handler, '2'), true,
            'the canonical MESSAGE v2 spelling must satisfy the handoff');

        for(const version of NON_CANONICAL_V2){
            assert.strictEqual(handler.util.getFormatVersion(version), 2,
                `${JSON.stringify(version)} must exercise the MESSAGE v2 parser mismatch`);
            assert.strictEqual(await matches(handler, version), false,
                `${JSON.stringify(version)} must not satisfy the raw handoff check`);
        }
    });
});
