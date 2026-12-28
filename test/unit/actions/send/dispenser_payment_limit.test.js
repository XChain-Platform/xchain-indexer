'use strict';

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { createMockIndexer } = require('../../../fixtures/mocks.js');
const Send = require('../../../../src/actions/send/index.js');
const {
    SOURCE, DESTINATION, makeActionsCtx, makeData, makeToken, makeBalances,
} = require('../token/send.test/helpers/send_harness.js');

describe('SEND dispenser payments have no user limit @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('settles a token SEND without a dispenser preflight refusal', async function(){
        const indexer = createMockIndexer();
        const actions = makeActionsCtx(indexer);
        const send = new Send(actions);
        indexer.indexerDb.getTokenInfo.resolves(makeToken());
        indexer.indexerDb.isActionAllowed.resolves(true);
        indexer.indexerDb.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
        indexer.indexerDb.getAddressBalances.resolves(makeBalances(1, 1000));
        indexer.indexerDb.findDispenserSends.resolves([]);
        const data = makeData({ SOURCE, BLOCK_INDEX: 1 });

        await send.parse(['0', 'TEST', '10', DESTINATION, null], data, false);

        assert.strictEqual(data.STATUS, 'valid');
        assert.strictEqual(indexer.indexerDb.createSend.callCount, 1);
        assert.strictEqual(indexer.indexerDb.createSend.firstCall.args[0].STATUS,
            'valid');
        sinon.assert.called(indexer.indexerDb.createDebit);
    });

    it('accepts every recipient in a multi-recipient SEND without a block meter', async function(){
        const indexer = createMockIndexer();
        const actions = makeActionsCtx(indexer);
        const send = new Send(actions);
        indexer.indexerDb.getTokenInfo.resolves(makeToken());
        indexer.indexerDb.isActionAllowed.resolves(true);
        indexer.indexerDb.getAddressPreferences.resolves({ FEE_PREFERENCE: 0, REQUIRE_MEMO: 0 });
        indexer.indexerDb.getAddressBalances.resolves(makeBalances(1, 1000));
        indexer.indexerDb.findDispenserSends.resolves([]);
        const data = makeData({ SOURCE, BLOCK_INDEX: 1, FORMAT: 1 });

        await send.parse(['1', 'TEST', '10', DESTINATION, '20', SOURCE, null], data, false);

        assert.strictEqual(indexer.indexerDb.createSend.callCount, 2);
        assert.strictEqual(indexer.indexerDb.countMatchingDispenserServices, undefined);
    });
});
