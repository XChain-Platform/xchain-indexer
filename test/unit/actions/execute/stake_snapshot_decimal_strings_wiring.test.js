/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 ********************************************************************/

'use strict';

const assert = require('assert');
const sinon = require('sinon');

const Execute = require('../../../../src/actions/execute/index.js');
const ProtocolChanges = require('../../../../src/protocol_changes.js');
const gateRegistry = require('../../../../src/consensus/gate_registry.js');
const { makeVm, executeData, buildExecute } = require('../execute.test/helpers/fixture.js');
const { REGISTRY_ONLY_STEMS } = require('../../../helpers/gate_modules.js');

const METER_KEY = 'stake_snapshot_meter_activation.STAKE_SNAPSHOT_METER_ACTIVATION';

afterEach(function () { sinon.restore(); });

describe('STAKE_SNAPSHOT_DECIMAL_STRINGS EXECUTE wiring @regression @tier1', function () {
    for(const active of [true, false]) {
        it('passes the activation verdict ' + active + ' into the snapshot handed to the VM', async function () {
            const { indexer, actionsCtx } = buildExecute();
            const contractStakeData = { stakeByPubkeyTick: {}, totalByTick: {}, stakersByTick: {} };
            const meterGate = sinon.stub(gateRegistry, 'activeAt').callThrough();
            meterGate.withArgs(METER_KEY).returns(active);
            const isEnabled = sinon.stub().callsFake(async name =>
                name === 'STAKE_SNAPSHOT_DECIMAL_STRINGS' ? active : true);
            actionsCtx.protocolChanges.isEnabled = isEnabled;
            actionsCtx.vm = makeVm();
            indexer.indexerDb.getContractStakeDataForVM.resolves(contractStakeData);
            indexer.indexerDb.getContractStakeRowCountForVM = active
                ? sinon.stub().resolves(4) : sinon.stub().rejects(new Error('must not count'));
            const handler = new Execute(actionsCtx);
            const data = executeData({ BLOCK_INDEX: 100 });
            await handler.parse(['0', '5', 'transfer', 'recipient', '50'], data, null);

            assert.ok(isEnabled.calledWith('STAKE_SNAPSHOT_DECIMAL_STRINGS', 100));
            const snapshotArgs = indexer.indexerDb.getContractStakeDataForVM.firstCall.args;
            assert.strictEqual(snapshotArgs[1], 100);
            assert.strictEqual(snapshotArgs[2], true);
            assert.strictEqual(snapshotArgs[3], active);
            assert.deepStrictEqual(actionsCtx.vm.execute.firstCall.args[0].contractStakeData, contractStakeData);
            assert.strictEqual(data.VM_GAS_BILLED, active ? 500 : 100);
            assert.strictEqual(actionsCtx.vm.execute.firstCall.args[0].gasCeiling, active ? 999600 : 1000000);
            assert.strictEqual(indexer.indexerDb.getContractStakeRowCountForVM.called, active);
            if(!active) return;

            assert.deepStrictEqual(ProtocolChanges.get(METER_KEY), {
                mainnet: 0,
                'BTC:testnet': 165450,
                'LTC:testnet': 5155700,
                'DOGE:testnet': 68153400,
                testnet: 165450,
                regtest: 0,
            });
            assert.ok(REGISTRY_ONLY_STEMS.includes('stake_snapshot_meter_activation'));
            const exhausted = buildExecute();
            exhausted.actionsCtx.vm = makeVm();
            exhausted.indexer.indexerDb.getContractStakeRowCountForVM = sinon.stub().resolves(10000);
            const exhaustedData = executeData({ BLOCK_INDEX: 100 });
            await new Execute(exhausted.actionsCtx).parse(
                ['0', '5', 'transfer', 'recipient', '50'], exhaustedData, null);
            assert.strictEqual(exhaustedData.STATUS, 'out_of_resource');
            assert.strictEqual(exhaustedData.VM_GAS_BILLED, 1000000);
            assert.strictEqual(exhausted.indexer.indexerDb.getContractStakeDataForVM.called, false);
            assert.strictEqual(exhausted.actionsCtx.vm.execute.called, false);
        });
    }
});

describe('STAKE_SNAPSHOT_METER mainnet execution @regression @tier1', function () {
    it('charges stake rows on mainnet at block 1 and reports budget exhaustion as gas', async function () {
        const charged = buildExecute();
        charged.actionsCtx.config.NETWORK = 'mainnet';
        charged.actionsCtx.config.COIN = 'BTC';
        charged.actionsCtx.vm = makeVm();
        charged.indexer.indexerDb.getContractStakeRowCountForVM = sinon.stub().resolves(4);
        const chargedData = executeData({ BLOCK_INDEX: 1 });
        await new Execute(charged.actionsCtx).parse(
            ['0', '5', 'transfer', 'recipient', '50'], chargedData, null);
        assert.strictEqual(chargedData.VM_GAS_BILLED, 500);
        assert.strictEqual(charged.actionsCtx.vm.execute.firstCall.args[0].gasCeiling, 999600);

        const exhausted = buildExecute();
        exhausted.actionsCtx.config.NETWORK = 'mainnet';
        exhausted.actionsCtx.config.COIN = 'BTC';
        exhausted.actionsCtx.vm = makeVm();
        exhausted.indexer.indexerDb.getContractStakeRowCountForVM = sinon.stub().resolves(10000);
        const exhaustedData = executeData({ BLOCK_INDEX: 1 });
        await new Execute(exhausted.actionsCtx).parse(
            ['0', '5', 'transfer', 'recipient', '50'], exhaustedData, null);
        assert.strictEqual(exhaustedData.STATUS, 'out_of_resource');
        assert.match(exhaustedData.VM_ERROR_MESSAGE, /^out_of_gas:/);
        assert.strictEqual(exhaustedData.VM_GAS_BILLED, 1000000);
        assert.strictEqual(exhausted.indexer.indexerDb.getContractStakeDataForVM.called, false);
        assert.strictEqual(exhausted.actionsCtx.vm.execute.called, false);
    });
});
