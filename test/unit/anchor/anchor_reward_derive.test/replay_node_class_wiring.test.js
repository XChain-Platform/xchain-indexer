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

const assert = require('assert');
const { proveRow } = require('../../../../src/consensus/anchor_reward_derive/mint_row.js');

const ROW = {
    reward_type: 'anchor_bundle', round_reference: 5, snapshot_block: 5,
    publisher: 'aa'.repeat(32), network: 'mainnet', doge_anchor_txid: 'a'.repeat(64)
};

function context(blockIndex, network) {
    const seen = [];
    return {
        seen,
        ctx: {
            blockIndex, minConfirmations: 60, legacyAnchorRewardPin: false,
            proof: { proveMined: async (expect) => { seen.push(expect); return 'verified'; } }
        },
        row: Object.assign({}, ROW, { network })
    };
}

describe('proveRow replayNodeClass wiring @regression @tier2', function () {
    it('hands proveMined an exact false below the mainnet boundary and an exact true from it', async function () {
        const below = context(981499, 'mainnet');
        await proveRow(below.row, below.ctx);
        assert.strictEqual(below.seen[0].replayNodeClass, false);
        const at = context(981500, 'mainnet');
        await proveRow(at.row, at.ctx);
        assert.strictEqual(at.seen[0].replayNodeClass, true);
    });

    it('reads regtest as armed from block 0', async function () {
        const c = context(0, 'regtest');
        await proveRow(c.row, c.ctx);
        assert.strictEqual(c.seen[0].replayNodeClass, true);
    });
});
