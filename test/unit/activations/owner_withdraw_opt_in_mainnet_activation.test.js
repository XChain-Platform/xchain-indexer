/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC, https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available; contact
 * legal@dankest.llc.
 *
 **********************************************************************
 * test/unit/activations/owner_withdraw_opt_in_mainnet_activation.test.js
 *
 * OWNER_WITHDRAW_OPT_IN mainnet flag-day. Pins the gate armed at mainnet genesis
 * (time 0, active at block 1) so a change to the mainnet time fails here.
 */

'use strict';

const assert = require('assert');
const fs = require('node:fs');
const path = require('node:path');
const ProtocolChanges = require('../../../src/protocol_changes.js');

const FLAG_TIMES = path.join(__dirname, '../../../src/protocol_changes/flag_times.js');

describe('OWNER_WITHDRAW_OPT_IN mainnet activation @regression @tier1', function () {
    it('is armed at mainnet block 1 and documents both genesis-active custody gates', async function () {
        const source = fs.readFileSync(FLAG_TIMES, 'utf8');
        assert.strictEqual(ProtocolChanges.OWNER_WITHDRAW_OPT_IN_MAINNET_TIME, 0);

        const protocolChanges = new ProtocolChanges({
            config: { NETWORK: 'mainnet' },
            util: {},
            decoderDb: {
                getBlockTime: async (blockIndex) => {
                    assert.strictEqual(blockIndex, 1);
                    return 1;
                },
            },
            indexerDb: {},
        });
        assert.strictEqual(await protocolChanges.isEnabled('OWNER_WITHDRAW_OPT_IN', 1), true);
        assert.match(source, /Mainnet: ARMED AT GENESIS \(0\)\.\nconst CONTROLLER_CUSTODY_GUARD_MAINNET_TIME = 0;/);
        assert.match(source, /Mainnet: ARMED AT GENESIS \(0\), matching CONTROLLER_CUSTODY_GUARD\.\nconst OWNER_WITHDRAW_OPT_IN_MAINNET_TIME = 0;/);
    });
});
