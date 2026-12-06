'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const path = require('path');

const ENTRY = path.resolve(__dirname, '..', '..', '..', '..', 'src', 'protocol_changes.js');
const { UNARMED } = require(ENTRY);
const { admitsPrelaunch } = require('../../../../src/consensus/gates/prelaunch_seed_sources.js');

describe('mainnet launch registry rows', function () {
    const reg = require(ENTRY);
    const keyed = (stem) => reg.rows().filter(([k]) => k.includes(stem));

    it('registers the launch instant on mainnet only', function () {
        const rows = keyed('mainnet_launch_activation.MAINNET_LAUNCH_ACTIVATION');
        assert.strictEqual(rows.length, 1);
        const value = rows[0][1];
        assert.strictEqual(value.mainnet, 1798761600);
        assert.strictEqual(value.testnet, UNARMED);
        assert.strictEqual(value.regtest, 0);
    });

    it('registers the pinned prelaunch seed source map', function () {
        const rows = keyed('prelaunch_seed_sources.PRELAUNCH_SEED_SOURCES');
        assert.strictEqual(rows.length, 1);
        const seedSources = rows[0][1];
        assert.deepStrictEqual(Object.keys(seedSources).sort(), [
            'BTC:mainnet',
            'DOGE:mainnet',
            'LTC:mainnet',
        ]);
        for (const sources of Object.values(seedSources)) {
            assert.ok(Array.isArray(sources));
            assert.ok(sources.every((source) => typeof source === 'string' && source.length > 0));
            assert.strictEqual(new Set(sources).size, sources.length);
        }
        assert.deepStrictEqual(seedSources, {
            'BTC:mainnet': ['1XChain3M4uRwcHqt4XuhVBUQ8cL4qQsA', '1ReserveD3HuFyyiNrs7FVN2S6wEJydND', '1AirdropPLR7UaYMtMNN6tRhiVL39tdRrD', '1Verify1vi11HodauDsRcsKbzshUyasdW', '1Verify2BwbHv7ixwu7nUqpNcoZmMNEZ9', '1Verify3UbCvjygFEfFYDMY1pfvRUPiXF', '1Verify4AqdJ9Uup5F4rPY7LE92TC21fQ', '1Verify5mVLUKjGpSjJHQD5n86kyPM2M1', '1GrQbLt8iqX2dXgDupFQU18onuBPuYuPQj', '153SLLi79aVNTVAyVSr3eBE1bJnvR9P3jS', 'bc1qld0kqx298tgad2n7puqeecm0ahx7lt73d08el2', 'bc1qcld7e0xyj2yv60qytl2tl2uh0uj62tzv33vx3k', 'bc1qxq7ezdeqejv4quf7ydflce7n59re5lyww7pv3u', 'bc1q9w2qqxct7efgll5ls5zxe0yj9vshw2kq3mguxf', '33rEn6kS5AYBZ6kNBhLf3nkQJu4XYVoUGu', '37t67ZoU5QAi5gGqu72KKWMCEFxM2VvwGy', '1FeesxM9LTEjBYVTkynK6jfDBgvksuh2WL', '1RewardsRQTXMAytLt4bBQvPEscKsSEXt', '1Donate1GERVKPW6GFQcnGeTa8dgL6Abyp', '1Donate2LkbBrsanwCVRPWZCXAqQcvcqGz', '1Donate3GBGSZzzrS9U9gUgURYKscAE6Yn'],
            'LTC:mainnet': ['ltc1qmmcah56dkqp366kqk58q403l987amvhw8f2yus', 'ltc1qmz4u7a0h0d3hxycsq3wfxmm2h2967r2d576ral', 'ltc1qjq8enz89uj07q9cpjrlmwnzgntsfn84xv8agnv', 'ltc1q5py7yusxldws0959fkg98pujuy3nnu7z7s4rjs', 'LXChainCN6yjHVqqS9tYzYVYZ8CCZcSx72', 'Lfees7tszAx5Gqam2fuqf6biaX3LXafM4H', 'Ldonate18tNZcVThKm5MX33EjvhaanJ6Mg', 'Ldonate2io846q2e7q8dUArh3TNnaq9ENb', 'Ldonate3FfyqbYQAYxo3qjFLcu28oUdAfn'],
            'DOGE:mainnet': ['DAirdrop9CmEXL2YVb8sMxGztswhi51G3h', 'DAPCmsM1mAs2x1R7Y33tnzLyvTqK95m6gn', 'DSGsZveqqLBZ9yYnTKZDMTpxq7r7EkpxQg', 'D6X8bYYLmWx4ALaPGXrPgALyCsFp7ggets', 'D7CDavvMwjtiJStdw5T3psCoJW1B8t7QwB', 'DGasfpttCnTijuuoAdiJ9sXJjG7vQ5pMkW', 'DFeesjvoMoVqd9UDuwDSAxzHMF5xZFgeG9', 'DDonate1RBcwGnCRNnVtwuCmQyWW1Gn25f', 'DDonate2o3Sg4phybp92oFpkmv8S9ZhGSV', 'DDonate3FCoUgi1bxW5r9c2p75uKTLw9qE', 'DStake11cTce9dg1juCoPGuowCE9NgtNho', 'DStake2n3SeDn33CTzZsJHgKuyA8g1ncDx', 'DStake3aWpemWNPfv1TxLG3LPCX6KyD67i', 'DStake46hYEN9jQ1vA2Ap47dwBpVcKW4yQ', 'DStake5yJd2WkDFNuiHviPzsrYe5H9CM7t'],
        });
    });

    it('admits nothing extra from the empty map before launch', function () {
        const seedSources = keyed('prelaunch_seed_sources.PRELAUNCH_SEED_SOURCES')[0][1];
        const input = { network: 'mainnet', coin: 'BTC', blockTime: 1, data: 'SEND|0|x', source: '1Seed' };
        assert.strictEqual(admitsPrelaunch(input, { launchActive: false, seedSources }), false);
    });
});
