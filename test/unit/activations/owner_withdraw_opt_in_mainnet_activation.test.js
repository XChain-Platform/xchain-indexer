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
