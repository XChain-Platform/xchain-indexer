'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createBaseData } = require('../../../../fixtures/mocks');
const {
    OWNER_ADDR, BLOCK_TIME, EXPIRATION, makeParams, useDispenserHarness,
} = require('./helpers/dispenser_harness.js');

let indexer, dispenser;
const bind = h => { ({ indexer, dispenser } = h); };

function createData(overrides = {}){
    return createBaseData(Object.assign({
        ACTION: 'DISPENSER', FORMAT: 0, SOURCE: OWNER_ADDR, COIN: 'BTC',
        BLOCK_INDEX: 1, BLOCK_TIME,
    }, overrides));
}

function params(){
    return makeParams(`0|BTC|JDOG|1||10|BTC||0.01|${OWNER_ADDR}||||${EXPIRATION}|||`);
}

describe('Dispenser open-address freedom @regression @tier1', function(){
    useDispenserHarness(bind);

    it('accepts repeated creates at the same payment address without a count query', async function(){
        for(let i = 0; i < 30; i++){
            const data = createData({ ACTION_INDEX: 700 + i });
            await dispenser.parse(params(), data, false);
            assert.strictEqual(data.STATUS, 'valid');
        }
        assert.strictEqual(indexer.indexerDb.countOpenDispensersAtAddress, undefined);
    });
});
