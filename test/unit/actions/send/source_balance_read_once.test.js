'use strict';

const assert = require('assert');
const prefetch = require('../../../../src/actions/send/prefetch.js');

describe('SEND source balance preload @regression @tier1', function () {
    it('uses one all-token read and keeps an independent GAS snapshot', async function () {
        let reads = 0;
        const balances = { 7: '12', 9: '34' };
        const handler = {
            config: { GAS: 'XCHAIN' },
            indexerDb: {
                async getAddressBalances(){ reads++; return balances; },
                async getTokenInfo(){ return { TICK_ID: 7 }; },
                async isActionAllowed(){ return true; },
            }
        };
        const data = { SOURCE: 'source', BLOCK_INDEX: 20, ACTION_INDEX: 100 };
        const context = await prefetch.loadSourceContext.call(handler, data);
        assert.strictEqual(reads, 1);
        assert.deepStrictEqual(context.gasBalances, context.balances);
        assert.notStrictEqual(context.gasBalances, context.balances);
        context.gasBalances[7] = '1';
        assert.strictEqual(context.balances[7], '12');
    });
});
