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
const fs = require('fs');
const path = require('path');

const ProtocolChanges = require('../../../../src/protocol_changes.js');
const { REGISTRY_ONLY_STEMS } = require('../../../helpers/gate_modules.js');

const ENV = 'XC_ANCHOR_FOLD_REGTEST_ACTIVATION';
const PARTS = path.join(__dirname, '..', '..', '..', '..', 'src', 'protocol_changes');
const KEYS = [
    'anchor_fold_activation.ANCHOR_FOLD_ACTIVATION',
    'archive_section_verdict_activation.ARCHIVE_SECTION_VERDICT_STATE_HASH_ACTIVATION',
];
const ROW_ROOT_KEY = 'anchor_row_root_activation.ANCHOR_ROW_ROOT_ACTIVATION';
const ROW_ROOT_ENV = 'XC_ANCHOR_ROW_ROOT_REGTEST_ACTIVATION';

function withEnv(value, fn) {
    const saved = process.env[ENV];
    try {
        if (value === undefined) delete process.env[ENV];
        else process.env[ENV] = value;
        return fn();
    } finally {
        if (saved === undefined) delete process.env[ENV];
        else process.env[ENV] = saved;
    }
}

describe('protocol_changes anchor fold rows', function () {
    it('ships the row root public heights and arms regtest only from its own variable', function () {
        const saved = process.env[ROW_ROOT_ENV];
        try {
            delete process.env[ROW_ROOT_ENV];
            assert.deepStrictEqual(ProtocolChanges.get(ROW_ROOT_KEY), {
                'BTC:mainnet': 981600, 'LTC:mainnet': 3235800, 'DOGE:mainnet': 6512600,
                mainnet: 9999999999, 'BTC:testnet': 167900, 'LTC:testnet': 5160800,
                'DOGE:testnet': 68208600, testnet: 9999999999, regtest: null,
            });
            process.env[ROW_ROOT_ENV] = 'armed';
            assert.strictEqual(ProtocolChanges.get(ROW_ROOT_KEY).regtest, 0);
        } finally {
            if(saved === undefined) delete process.env[ROW_ROOT_ENV];
            else process.env[ROW_ROOT_ENV] = saved;
        }
    });

    it('ships both activation maps with registry-defined mainnet and v0.21.3 testnet heights', function () {
        withEnv(undefined, () => {
            for (const key of KEYS) {
                const row = ProtocolChanges.get(key);
                assert.deepStrictEqual(row, {
                    mainnet: row.mainnet,
                    'BTC:testnet': 155001,
                    'LTC:testnet': 4906040,
                    'DOGE:testnet': 67962387,
                    testnet: 9999999999,
                    regtest: null,
                });
            }
        });
    });

    it('arms both regtest entries from the shared venue variable', function () {
        for (const value of ['armed', '12']) {
            withEnv(value, () => {
                const expected = value === 'armed' ? 0 : 12;
                for (const key of KEYS) assert.strictEqual(ProtocolChanges.get(key).regtest, expected);
            });
        }
    });

    it('follows the mainnet registry boundary and the v0.21.3 testnet boundary', function () {
        withEnv(undefined, () => {
            for (const key of KEYS) {
                const mainnet = ProtocolChanges.get(key).mainnet;
                assert.strictEqual(ProtocolChanges.activeAt(key, 'mainnet', 'DOGE', 99999999, 0), 99999999 >= mainnet);
                assert.strictEqual(ProtocolChanges.activeAt(key, 'testnet', 'DOGE', 67962386, 0), false);
                assert.strictEqual(ProtocolChanges.activeAt(key, 'testnet', 'DOGE', 67962387, 0), true);
            }
        });
    });

    it('classifies both stems as registry-only', function () {
        assert.ok(REGISTRY_ONLY_STEMS.includes('anchor_fold_activation'));
        assert.ok(REGISTRY_ONLY_STEMS.includes('archive_section_verdict_activation'));
        assert.ok(REGISTRY_ONLY_STEMS.includes('anchor_row_root_activation'));
    });

    it('keeps every shared row part at or under 400 lines', function () {
        const names = fs.readdirSync(PARTS).filter((name) => /^shared_rows_\d+\.js$/.test(name));
        for (const name of names) {
            const text = fs.readFileSync(path.join(PARTS, name), 'utf8');
            const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
            assert.ok(lines <= 400, name + ' is ' + lines + ' lines');
        }
    });
});
