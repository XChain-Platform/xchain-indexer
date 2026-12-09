'use strict';

// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

const assert = require('assert');
const sinon = require('sinon');
const ProtocolChanges = require('../../../../src/protocol_changes.js');
const { gateHeightMap, classifyGateMoves } = require('../../../../src/consensus/retroactive/gate_heights.js');
const { CONTRACT, makeVm, executeData, buildExecute } = require('../../actions/execute.test/helpers/fixture.js');
const Execute = require('../../../../src/actions/execute/index.js');

const KEY = 'transaction_payment_activation.TRANSACTION_PAYMENT_ACTIVATION';
// The reader passes the indexer's own coin and block index, so each chain arms at its own height.
const BOUNDARY = { BTC: 981500, LTC: 3235500, DOGE: 6512500 };
// Mainnet tips read for the 1.0.2 cut; every boundary sits above them.
const TIPS = { BTC: 979251, LTC: 3225900, DOGE: 6488366 };

function active(network, coin, height){
    return ProtocolChanges.registry.activeAt(KEY, network, coin, height, null);
}

// Run one EXECUTE on a mainnet indexer of the given coin and return what the VM received.
async function executeAt(coin, height){
    const { indexer, actionsCtx } = buildExecute();
    const vm = makeVm();
    actionsCtx.vm = vm;
    actionsCtx.config.NETWORK = 'mainnet';
    actionsCtx.config.COIN = coin;
    indexer.indexerDb.getTransactionPaymentsForVM.resolves([{ tick: 'TEST', amount: '10' }]);
    const handler = new Execute(actionsCtx);
    await handler.parse(['0', String(CONTRACT), 'bid', ''], executeData({ FORMAT: 0, BLOCK_INDEX: height }), null);
    return vm.execute.firstCall.args[0];
}

describe('1.0.2 mainnet transaction payment row @regression @tier1', function () {
    afterEach(function () { sinon.restore(); });

    for(const coin of Object.keys(BOUNDARY)){
        it('holds the payment context off below the ' + coin + ' boundary and on at it', function () {
            assert.strictEqual(active('mainnet', coin, 0), false);
            assert.strictEqual(active('mainnet', coin, 981499), false);
            assert.strictEqual(active('mainnet', coin, BOUNDARY[coin] - 1), false);
            assert.strictEqual(active('mainnet', coin, BOUNDARY[coin]), true);
        });

        it('hands the VM the payment context only from the ' + coin + ' boundary', async function () {
            const before = await executeAt(coin, BOUNDARY[coin] - 1);
            assert.strictEqual(Object.hasOwn(before, 'transactionPayment'), false);
            sinon.restore();
            const after = await executeAt(coin, BOUNDARY[coin]);
            assert.deepStrictEqual(after.transactionPayment, { TEST: '10' });
        });
    }

    it('records a future boundary on every mainnet indexer, so an in-place upgrade moves no gate', function () {
        for(const coin of Object.keys(BOUNDARY)){
            const current = gateHeightMap(ProtocolChanges, 'mainnet', coin);
            assert.strictEqual(current[KEY], BOUNDARY[coin], coin);
            const recorded = { ...current };
            delete recorded[KEY];
            const moves = classifyGateMoves({ recorded, current, tip: TIPS[coin], blockTimes: [] });
            assert.deepStrictEqual(moves.refused.map(move => move.key), [], coin);
        }
    });

    it('arms testnet per chain at a recorded height and regtest from genesis', function () {
        const row = ProtocolChanges.get(KEY);
        assert.strictEqual(row.testnet, ProtocolChanges.UNARMED);
        assert.strictEqual(row.regtest, 0);
        for(const coin of Object.keys(BOUNDARY)){
            const height = row[coin + ':testnet'];
            assert.ok(Number.isSafeInteger(height) && height > 0, coin);
            assert.strictEqual(active('testnet', coin, height - 1), false, coin);
            assert.strictEqual(active('testnet', coin, height), true, coin);
            assert.strictEqual(active('regtest', coin, 0), true, coin);
        }
    });
});
