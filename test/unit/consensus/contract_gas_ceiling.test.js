'use strict';

const assert = require('assert');
const gateRegistry = require('../../../src/consensus/gate_registry.js');

const MODULE = '../../../src/actions/execute/native_metered_gas.js';
const HEIGHTS = {
    mainnet: { BTC: 982272, LTC: 3238988, DOGE: 6520420 },
    testnet: { BTC: 169121, LTC: 5206175, DOGE: 68219171 },
};

describe('release contract gas ceiling @regression @tier1', function () {
    it('does not add or change a rules fingerprint row', function () {
        const before = gateRegistry.rows();
        delete require.cache[require.resolve(MODULE)];
        require(MODULE);
        assert.deepStrictEqual(gateRegistry.rows(), before);
    });

    it('changes only at each public chain release height', function () {
        const { contractGasCeilingAt, MAX_CONTRACT_GAS, RELEASE_CONTRACT_GAS } = require(MODULE);
        for(const [network, coins] of Object.entries(HEIGHTS)){
            for(const [coin, height] of Object.entries(coins)){
                const config = { NETWORK: network, COIN: coin };
                assert.strictEqual(contractGasCeilingAt(config, height - 1), MAX_CONTRACT_GAS);
                assert.strictEqual(contractGasCeilingAt(config, height), RELEASE_CONTRACT_GAS);
                assert.strictEqual(contractGasCeilingAt(config, height + 1), RELEASE_CONTRACT_GAS);
            }
        }
    });

    it('returns the same decisions after rollback and a forward replay', function () {
        const { contractGasCeilingAt } = require(MODULE);
        const config = { NETWORK: 'mainnet', COIN: 'BTC' };
        const forward = [982271, 982272, 982273].map((height) => contractGasCeilingAt(config, height));
        const rollback = [982273, 982272, 982271].map((height) => contractGasCeilingAt(config, height));
        assert.deepStrictEqual(rollback, forward.slice().reverse());
        assert.deepStrictEqual(
            [982271, 982272, 982273].map((height) => contractGasCeilingAt(config, height)),
            forward);
    });
});
