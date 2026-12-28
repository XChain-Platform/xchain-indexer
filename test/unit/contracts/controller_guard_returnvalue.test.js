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
 * runControllerGuard: guard return-value (royalty payoutLegs) parsing.
 *
 * REGRESSION GUARD for a real bug: vm.execute() returns `returnValue` as a
 * JSON-SERIALIZED STRING (the contract wrapper JSON-stringifies the contract's
 * return inside the isolate), but runControllerGuard read it as an object
 * (`typeof ret === 'object'`), so the payoutLegs branch was dead code and the
 * guard's royalty/fee legs were silently dropped (the royalty split had no effect).
 * The original royalty unit test fed a mock returnValue as an OBJECT, so it
 * never exercised the real string shape (mock-vs-reality). This pins the string
 * path end-to-end through runControllerGuard. Pure (fakes the VM + DB); runs on
 * any Node.
 ********************************************************************/

const assert = require('assert');
const sinon  = require('sinon');
const { createMockIndexer } = require('../../fixtures/mocks');
const Execute = require('../../../src/actions/execute/index.js');

// A valid regtest (BTC) P2PKH address so isCryptoAddress() accepts the leg.
const ADDR = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH';

function buildHandler(vmResult, manifest = null) {
    const indexer = createMockIndexer();
    const db = indexer.indexerDb;
    // The stored source of a contract that deployed at/after CONTRACT_META_REQUIRED
    // always carries `meta`, so the fixture does too. The EXECUTE path
    // never re-evaluates meta (the verdict lives in actions/deploy.js alone), so this
    // is fixture realism, not a behaviour this suite asserts.
    db.getContract               = sinon.stub().resolves({ code: "module.exports={meta:{name:'Guard',description:'Controller guard fixture.',version:'1.0.0'},guard:function(){}};", status_id: 7 });
    // Phase E: per-contract manifest (null = no declared manifest → unrestricted, global cap).
    db.getContractPermissions    = sinon.stub().resolves(manifest);
    db.getStatusString           = sinon.stub().resolves('valid');
    db.getContractState          = sinon.stub().resolves({});
    db.getOracleDataForVM        = sinon.stub().resolves({});
    db.getCrossChainDataForVM    = sinon.stub().resolves({});
    db.getPollResultsForVM       = sinon.stub().resolves({ polls: {} });
    db.getContractStakeDataForVM = sinon.stub().resolves({});
    // Present in the current working tree (getBalance support); harmless if absent.
    db.buildVmBalancesAndTokenInfo = sinon.stub().resolves({ balances: {}, tokenInfo: {} });
    db.createSavepoint           = sinon.stub().resolves('sp');
    db.releaseSavepoint          = sinon.stub().resolves();
    db.rollbackToSavepoint       = sinon.stub().resolves();
    db.createContractState       = sinon.stub().resolves();
    db.createContractEmission    = sinon.stub().resolves();
    // The guard writes a parent contract_executions row so its emissions resolve through the
    // contract_hash INNER JOIN; doQuery backs the per-action emission-position offset.
    db.createContractExecution   = sinon.stub().resolves();
    db.doQuery                   = sinon.stub().resolves([{ cnt: 0 }]);
    db.countContractEmissionsForExecution =
        require('../../../src/db/contracts').countContractEmissionsForExecution.bind(db);
    indexer.vm    = { execute: sinon.stub().resolves(vmResult) };
    indexer.hubDb = null;
    return new Execute(indexer);
}

const opts = () => ({
    actionType: 'ORDER_CREATE', controllerIndex: 5, tick: 'TOK',
    from: ADDR, to: '', amount: '100', price: '100', proceedsTick: 'PAY',
    hostData: { ACTION_INDEX: 10, BLOCK_INDEX: 100, BLOCK_TIME: 1700000000,
                SOURCE: ADDR, TX_HASH: 'aa', TX_INDEX: 1, TX_VOUT: 0 },
    callDepth: 0, seq: 0,
});

const vmOk = (returnValue) => ({
    success: true, error: null, gasUsed: 100, returnValue,
    stateChanges: [], stateDeletes: [], emittedActions: [], logs: [],
});

describe('runControllerGuard: guard returnValue parsing (royalty payoutLegs) @regression @tier1', function () {
    it('parses payoutLegs from a JSON-STRING returnValue (the real VM shape)', async function () {
        // This is exactly what vm.execute() emits: a serialized string, NOT an object.
        const handler = buildHandler(vmOk(JSON.stringify({ payoutLegs: [{ to: ADDR, bps: 250 }, { to: ADDR, bps: 100 }] })));
        const res = await handler.runControllerGuard(opts());
        assert.strictEqual(res.allow, true, 'guard allows the listing');
        assert.ok(Array.isArray(res.payoutLegs), 'payoutLegs is parsed from the string returnValue (regression: was null)');
        assert.strictEqual(res.payoutLegs.length, 2);
        assert.deepStrictEqual(res.payoutLegs, [{ to: ADDR, bps: 250 }, { to: ADDR, bps: 100 }]);
    });

    it('returns null payoutLegs when the guard returns no legs', async function () {
        const handler = buildHandler(vmOk(JSON.stringify({})));
        const res = await handler.runControllerGuard(opts());
        assert.strictEqual(res.allow, true);
        assert.strictEqual(res.payoutLegs, null);
    });

    it('denies an activated oversized guard return before committing effects', async function () {
        const oversized = Object.assign(vmOk(null), { returnOversize: true });
        const handler = buildHandler(oversized);
        const res = await handler.runControllerGuard(opts());
        assert.strictEqual(res.allow, false);
        assert.strictEqual(res.reason, 'controller (return payload too large)');
        assert.strictEqual(handler.indexerDb.createContractState.called, false);
        assert.strictEqual(handler.indexerDb.createContractEmission.called, false);
        assert.strictEqual(handler.indexerDb.createContractExecution.called, false);
    });

    it('denies (fail-closed) on a malformed payout leg', async function () {
        const handler = buildHandler(vmOk(JSON.stringify({ payoutLegs: [{ to: 'not-an-address', bps: 250 }] })));
        const res = await handler.runControllerGuard(opts());
        assert.strictEqual(res.allow, false, 'a bad leg denies the action');
        assert.ok(/payout leg/.test(res.reason || ''), 'reason names the bad leg');
    });

    it('reads bps by the leading digits of its text form', async function () {
        const read = [['250', 250], [250.5, 250], [2.5, 2], ['1e5', 1]];
        for(const [bps, expected] of read){
            for(const to of [ADDR, [ADDR]]){
                const handler = buildHandler(vmOk(JSON.stringify({ payoutLegs: [{ to, bps }] })));
                const res = await handler.runControllerGuard(opts());
                assert.deepStrictEqual([res.allow, res.payoutLegs], [true, [{ to: ADDR, bps: expected }]], JSON.stringify(bps));
            }
        }
    });

    it('denies unreadable payout fields without throwing', async function () {
        const noText = { toString: 1, valueOf: 1 };
        const wrong = [
            null,
            { to: ADDR, bps: 'many' },
            { to: ADDR, bps: -1 },
            { to: ADDR, bps: noText },
            { to: noText, bps: 250 },
            { to: { value: ADDR }, bps: 250 },
        ];
        for(const leg of wrong){
            const handler = buildHandler(vmOk(JSON.stringify({ payoutLegs: [leg] })));
            const res = await handler.runControllerGuard(opts());
            assert.strictEqual(res.allow, false, JSON.stringify(leg));
            assert.strictEqual(res.reason, 'controller (bad payout leg)', JSON.stringify(leg));
        }
    });

    it('denies when the total take exceeds CONTROLLER_MAX_TAKE_BPS', async function () {
        const handler = buildHandler(vmOk(JSON.stringify({ payoutLegs: [{ to: ADDR, bps: 9000 }, { to: ADDR, bps: 2000 }] })));
        const res = await handler.runControllerGuard(opts());
        assert.strictEqual(res.allow, false, 'Σbps > cap denies');
        assert.ok(/cap|payout/.test(res.reason || ''));
    });

    // ---- Phase E: per-contract maxTakeBps tightens the effective cap ----

    it('denies legs over a TIGHTER per-contract maxTakeBps (under the global cap)', async function () {
        // Σbps = 500, well under the global 10000, but the contract's manifest caps at 300.
        const handler = buildHandler(
            vmOk(JSON.stringify({ payoutLegs: [{ to: ADDR, bps: 300 }, { to: ADDR, bps: 200 }] })),
            { permissions: null, maxTakeBps: 300 }
        );
        const res = await handler.runControllerGuard(opts());
        assert.strictEqual(res.allow, false, 'per-contract maxTakeBps tightens the cap');
        assert.ok(/cap|payout/.test(res.reason || ''));
    });

    it('allows legs within a tighter per-contract maxTakeBps', async function () {
        // Σbps = 250 <= the manifest cap 300 → allowed, legs preserved.
        const handler = buildHandler(
            vmOk(JSON.stringify({ payoutLegs: [{ to: ADDR, bps: 250 }] })),
            { permissions: null, maxTakeBps: 300 }
        );
        const res = await handler.runControllerGuard(opts());
        assert.strictEqual(res.allow, true, 'within the tighter cap is allowed');
        assert.deepStrictEqual(res.payoutLegs, [{ to: ADDR, bps: 250 }]);
    });
});

describe('runControllerGuard: guard returnValue parsing (royalty payoutLegs) @regression @tier1', function () {
    it('a per-contract maxTakeBps cannot RELAX the global cap', async function () {
        // Manifest declares 10000 but Σbps = 11000 still exceeds the global 10000; the
        // effective cap is min(global, per-contract), never the looser of the two.
        const handler = buildHandler(
            vmOk(JSON.stringify({ payoutLegs: [{ to: ADDR, bps: 9000 }, { to: ADDR, bps: 2000 }] })),
            { permissions: null, maxTakeBps: 10000 }
        );
        const res = await handler.runControllerGuard(opts());
        assert.strictEqual(res.allow, false, 'global cap still binds');
        assert.ok(/cap|payout/.test(res.reason || ''));
    });
});

// Pins that returned legs are VALIDATED at every invocation point, not silently discarded:
// only ORDER/SWAP create apply them, but a bad set still denies a dispenser or a SEND.
describe('runControllerGuard: payoutLegs are validated outside ORDER/SWAP create @regression @tier1', function () {
    for (const actionType of ['DISPENSER_CREATE', 'SEND']) {
        const optsFor = () => Object.assign(opts(), { actionType });

        it(actionType + ': a malformed leg denies with controller (bad payout leg)', async function () {
            const handler = buildHandler(vmOk(JSON.stringify({ payoutLegs: [{ to: 'not-an-address', bps: 250 }] })));
            const res = await handler.runControllerGuard(optsFor());
            assert.strictEqual(res.allow, false);
            assert.strictEqual(res.reason, 'controller (bad payout leg)');
        });

        it(actionType + ': an over-cap total denies with controller (payout exceeds cap)', async function () {
            const handler = buildHandler(vmOk(JSON.stringify({ payoutLegs: [{ to: ADDR, bps: 9000 }, { to: ADDR, bps: 2000 }] })));
            const res = await handler.runControllerGuard(optsFor());
            assert.strictEqual(res.allow, false);
            assert.strictEqual(res.reason, 'controller (payout exceeds cap)');
        });

        it(actionType + ': a well-formed in-cap leg is allowed', async function () {
            const handler = buildHandler(vmOk(JSON.stringify({ payoutLegs: [{ to: ADDR, bps: 250 }] })));
            const res = await handler.runControllerGuard(optsFor());
            assert.strictEqual(res.allow, true);
        });
    }
});

// Pins that a contract address is never a valid payout leg: it denies as a bad leg at every
// invocation point, so a cross-chain listing never reaches the not-payable verdict with one.
describe('runControllerGuard: a contract-address payout leg is a bad leg everywhere @regression @tier1', function () {
    for (const actionType of ['ORDER_CREATE', 'SWAP_CREATE', 'DISPENSER_CREATE', 'SEND']) {
        it(actionType + ': a contract-address leg denies with controller (bad payout leg)', async function () {
            const legs = [{ to: ADDR, bps: 100 }, { to: 'C:BTC:5', bps: 100 }];
            const handler = buildHandler(vmOk(JSON.stringify({ payoutLegs: legs })));
            const res = await handler.runControllerGuard(Object.assign(opts(), { actionType }));
            assert.strictEqual(res.allow, false, 'a contract-address leg denies the action');
            assert.strictEqual(res.reason, 'controller (bad payout leg)');
        });
    }
});
