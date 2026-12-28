'use strict';

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const gateRegistry = require('../../../src/consensus/gate_registry.js');
const contractWork = require('../../../src/consensus/contract_work_limit.js');
const dispenserWork = contractWork;

const HEIGHTS = gateRegistry.get(contractWork.ACTIVATION_KEY);

describe('bounded dispenser work @regression @tier1', function(){
    it('uses the contract-work height on mainnet and testnet for all three coins', function(){
        for(const network of ['mainnet', 'testnet']){
            for(const coin of ['BTC', 'LTC', 'DOGE']){
                const height = HEIGHTS[coin + ':' + network];
                const config = { NETWORK: network, COIN: coin };
                assert.strictEqual(dispenserWork.active(config, { BLOCK_INDEX: height - 1 }), false);
                assert.strictEqual(dispenserWork.active(config, { BLOCK_INDEX: height }), true);
                assert.strictEqual(dispenserWork.active(config, { BLOCK_INDEX: height + 1 }), true);
            }
        }
    });

    it('defines no user dispenser or token-payment caps', function(){
        assert.strictEqual(dispenserWork.MAX_OPEN_DISPENSERS_PER_ADDRESS, undefined);
        assert.strictEqual(dispenserWork.DISPENSER_TOKEN_SERVICE_CAPS, undefined);
        assert.strictEqual(dispenserWork.reserveDispenserTokenServices, undefined);
    });

    it('charges 40,000 call units before every contract dispenser attempt', function(){
        const handler = { config: { NETWORK: 'regtest', COIN: 'BTC' }, indexerDb: {} };
        const data = {
            BLOCK_INDEX: 1,
            IS_EMISSION: true,
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 40000 },
            CONTRACT_CALL_WORK_LEDGER: { units: contractWork.ROOT_RUN_UNITS + contractWork.EMISSION_UNITS },
        };
        assert.strictEqual(dispenserWork.chargeContractDispenserServices(handler, data, 1), 6600);
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units,
            contractWork.ROOT_RUN_UNITS + contractWork.EMISSION_UNITS + 6600);
        assert.strictEqual(data.EMISSION_LIMIT_LEDGER.workUnits, 46600);
    });

    it('consumes the remaining call reservation when a dispenser attempt would cross it', function(){
        const handler = { config: { NETWORK: 'regtest', COIN: 'BTC' }, indexerDb: {} };
        const data = {
            BLOCK_INDEX: 1,
            IS_EMISSION: true,
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: 40000 },
            CONTRACT_CALL_WORK_LEDGER: { units: contractWork.MAX_CALL_WORK_UNITS - 39999 },
        };
        assert.throws(() => dispenserWork.chargeContractDispenserServices(handler, data, 7),
            /contract work: call limit exceeded/);
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units, contractWork.MAX_CALL_WORK_UNITS);
    });
});
