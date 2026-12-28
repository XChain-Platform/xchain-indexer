'use strict';

const assert = require('assert');
const contractWork = require('../../../src/consensus/contract_work_limit.js');

describe('dispenser work exports @regression @tier1', function(){
    it('exports only contract charging, not user caps', function(){
        assert.strictEqual(contractWork.MAX_OPEN_DISPENSERS_PER_ADDRESS, undefined);
        assert.strictEqual(contractWork.DISPENSER_TOKEN_SERVICE_CAPS, undefined);
        assert.strictEqual(contractWork.reserveDispenserTokenServices, undefined);
        assert.strictEqual(typeof contractWork.chargeContractDispenserServices, 'function');
    });
});
