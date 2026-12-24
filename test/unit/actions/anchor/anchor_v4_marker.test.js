'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { stubGate } = require('../../../helpers/gate_modules.js');
const { createBaseData } = require('../../../fixtures/mocks');
const { v0Params, armAnchor, disarmAnchor } = require('./anchor.test/helpers/anchor_fixtures.js');

const MARKER_GATE = 'anchor_supersession_marker_activation.ANCHOR_SUPERSESSION_MARKER_ACTIVATION';

describe('ANCHOR v4 supersession marker @regression @tier1', function(){
    let fixture;

    beforeEach(function(){ fixture = armAnchor(); });
    afterEach(function(){ sinon.restore(); disarmAnchor(fixture); });

    it('verifies and stores the signed supersession pair from the section', async function(){
        stubGate(sinon, MARKER_GATE, true);
        const params = v0Params();
        params[0] = '4';
        params.splice(16, 0, '450', 'c'.repeat(64));
        const data = createBaseData({ ACTION: 'ANCHOR', FORMAT: 4, COIN: 'DOGE' });

        await fixture.handler.parse(params, data, null);

        assert.strictEqual(data.STATUS, 'valid');
        const row = fixture.indexer.indexerDb.createAnchorAction.firstCall.args[0];
        assert.strictEqual(row.FORMAT, 4);
        assert.strictEqual(row.SUPERSEDES_FROM, '450');
        assert.strictEqual(row.RULES_DIGEST, 'c'.repeat(64));
    });
});
