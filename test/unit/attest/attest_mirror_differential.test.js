/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 *
 * ATTEST_RESULT mirror binding differential scenarios.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const Utility = require('../../../src/utility.js');
const { stubGate } = require('../../helpers/gate_modules.js');
const CHAIN_RESPONSE_KEY = 'attest_chain_response_activation.ATTEST_CHAIN_RESPONSE_ACTIVATION';
const {
    EXPECTED_DEVELOP_DIVERGENCES,
    FIXTURES,
    REQUEST_ID,
    compareResult,
    runFixture,
} = require('../../helpers/attest_mirror_differential.js');

function productionSelector() {
    const util = new Utility({ COIN: 'BTC', NETWORK: 'regtest' });
    return ({ mirrorRows, requestRows, block, context, network, coin }) => {
        assert.strictEqual(context.currentBlockCommitted, false,
            'the mirror pass must be observable before the current block row commits');
        return util.selectApplicableAttestationResponses(
            mirrorRows, requestRows, block.height, context.actionTime, network, coin);
    };
}

function outcome(result, phase, node) {
    return result[phase][node][REQUEST_ID];
}

function run(name) {
    const result = runFixture(name, productionSelector());
    return { result, comparison: compareResult(result) };
}

function runChainEra(name) {
    stubGate(sinon, CHAIN_RESPONSE_KEY, true);
    const result = runFixture(name, productionSelector(), { chainEra: true });
    return { result, comparison: compareResult(result) };
}

describe('ATTEST_RESULT mirror binding differential harness @security @regression', function () {
    beforeEach(function(){ stubGate(sinon, CHAIN_RESPONSE_KEY, false); });
    afterEach(function(){ sinon.restore(); });
    it('detects selective delivery as the documented develop divergence', function () {
        const { result, comparison } = run('selective-delivery');
        assert.strictEqual(comparison.agree, false, EXPECTED_DEVELOP_DIVERGENCES['selective-delivery']);
        assert.deepStrictEqual(outcome(result, 'live', 'N1'), outcome(result, 'replay', 'N1'));
        assert.strictEqual(outcome(result, 'live', 'N1').type, 'bind');
        assert.strictEqual(outcome(result, 'live', 'N2').type, 'expiry');
    });

    it('detects late release in live processing and from-genesis replay', function () {
        const { result, comparison } = run('late-release');
        assert.strictEqual(comparison.agree, false, EXPECTED_DEVELOP_DIVERGENCES['late-release']);
        assert.strictEqual(outcome(result, 'live', 'N1').block, 102);
        assert.strictEqual(outcome(result, 'live', 'N2').block, 104);
        assert.strictEqual(outcome(result, 'replay', 'N1').block, 102);
        assert.strictEqual(outcome(result, 'replay', 'N2').block, 102);
    });

    it('converges when one node obtains the row by peer catchup', function () {
        const { result, comparison } = run('peer-catchup');
        assert.strictEqual(comparison.agree, true, JSON.stringify(comparison.differences));
        assert.deepStrictEqual(new Set(result.trace.deliveries.map(item => item.mode)), new Set(['gossip', 'catchup']));
        assert.strictEqual(outcome(result, 'live', 'N1').block, 102);
    });

    it('converges after a node switches hubs mid-sequence', function () {
        const { result, comparison } = run('hub-failover');
        assert.strictEqual(comparison.agree, true, JSON.stringify(comparison.differences));
        assert.deepStrictEqual(result.trace.switches, [{ node: 'N1', hub: 'B', before: 101 }]);
        assert.strictEqual(outcome(result, 'replay', 'N1').body, 'honest response');
    });

    it('uses action time while the current block row is still uncommitted', function () {
        const { result, comparison } = run('action-time-clock-read');
        assert.strictEqual(comparison.agree, true, JSON.stringify(comparison.differences));
        const atBinding = result.trace.evaluations.filter(item => item.block.height === 102);
        assert.ok(atBinding.length >= 4, 'both live and replay nodes evaluate the binding block');
        assert.ok(atBinding.every(item => item.currentBlockCommitted === false && item.committedBlockTime === null));
        assert.strictEqual(outcome(result, 'live', 'N1').block, 102);
    });

    it('detects the redundancy-1 competing body as the documented develop divergence', function () {
        const name = 'redundancy-1-self-signed-competing-body';
        const { result, comparison } = run(name);
        assert.strictEqual(comparison.agree, false, EXPECTED_DEVELOP_DIVERGENCES[name]);
        assert.strictEqual(outcome(result, 'live', 'N1').block, outcome(result, 'live', 'N2').block,
            'the body difference is visible even when the bind height matches');
        assert.strictEqual(outcome(result, 'live', 'N1').body, 'honest response');
        assert.strictEqual(outcome(result, 'live', 'N2').body, 'competing response');
    });

    it('keeps the expected-divergence list explicit and limited to the three known cases', function () {
        assert.deepStrictEqual(Object.keys(EXPECTED_DEVELOP_DIVERGENCES).sort(), [
            'late-release',
            'redundancy-1-self-signed-competing-body',
            'selective-delivery',
        ]);
        assert.strictEqual(Object.keys(FIXTURES).length, 6);
    });

    for(const name of ['selective-delivery', 'late-release',
        'redundancy-1-self-signed-competing-body']){
        it('converges above the chain-response gate for ' + name, function () {
            const { result, comparison } = runChainEra(name);
            assert.strictEqual(comparison.agree, true, JSON.stringify(comparison.differences));
            assert.strictEqual(outcome(result, 'live', 'N1').block, 102);
            assert.strictEqual(outcome(result, 'live', 'N2').body, 'honest response');
            assert.ok(result.trace.chainActions.some(action =>
                action.format === 7 && action.block === 102 && action.valid));
        });
    }
});
