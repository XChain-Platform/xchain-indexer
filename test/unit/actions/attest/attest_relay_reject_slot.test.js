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
 * test/unit/actions/attest/attest_relay_reject_slot.test.js
 *
 * A refused ATTEST row must not occupy the request_id it named after activation.
 *
 * WHY THIS FILE EXISTS. The sibling relay tests reach the database through
 * sinon stubs, which can prove that createAttestationRequest was CALLED but
 * never that its row survived. The whole defect lives in the gap between those
 * two: the v3 admission lookups already skip refused rows, so the federation's
 * real relay is admitted and stamped valid/pending, and then the single-v0
 * guard inside createAttestationRequest counts the griefer's stored refusal and
 * drops the honest row with a console warning. A stubbed db is green through
 * every step of that.
 *
 * So this file runs the REAL createAttestationRequest and the REAL relay
 * lookups against an in-memory attests table, and asserts on the rows that
 * survive rather than on the calls that were made.
 */

'use strict';

process.env.INDEXER_COIN    = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const crypto = require('crypto');
const sinon  = require('sinon');

const { createMockIndexer, createBaseData } = require('../../../fixtures/mocks');

const Attest          = require('../../../../src/actions/attest/index.js');
const Database        = require('../../../../src/db');
const swq             = require('../../../../src/consensus/stake_weighted_quorum.js');
const ed25519         = require('../../../../src/consensus/ed25519.js');
const eq              = require('../../../../src/consensus/equivocation_header.js');
const { collectRequestStatus } = require('../../../../src/consensus/state_hash/mutation_sections.js');
const { resolveAttestSlot } = require('../../../../src/actions/slash/resolve_slot.js');
const { stubActiveAt } = require('../../../helpers/gate_modules.js');
const RELAY_KEY = 'attest_relay_activation.ATTEST_RELAY_ACTIVATION';
const REFUSED_V0_KEY = 'attest_refused_v0_slot_activation.ATTEST_REFUSED_V0_SLOT_ACTIVATION';

const PUBKEY_A = 'a'.repeat(64);
const SIG_A    = '1'.repeat(128);
// The id the federation is about to relay. Public on the origin chain before the
// home-chain broadcast, which is the entire premise of the griefing attack.
const REQ_ID   = 'd'.repeat(64);

function v0Params(requestId = REQ_ID) {
    return [0, requestId, 'http_get', 'payload', 'callback', '[]', 1, 10, '', ''];
}

// The griefer's wire: the real id, an unknown provider. Any refusal reason works;
// what matters is that the verdict is 'rejected' and the row is stored.
function v3Params(o = {}) {
    return [
        3,
        o.requestId      !== undefined ? o.requestId      : REQ_ID,
        o.originChain    !== undefined ? o.originChain    : 'LTC',
        o.originAction   !== undefined ? o.originAction   : 4242,
        o.providerId     !== undefined ? o.providerId     : 'http_get',
        o.payload        !== undefined ? o.payload        : 'https://example.com/score',
        o.redundancy     !== undefined ? o.redundancy     : 1,
        o.deadlineBlocks !== undefined ? o.deadlineBlocks : 10,
        o.snapshotBlock  !== undefined ? o.snapshotBlock  : 100,
        1, PUBKEY_A, SIG_A,
    ];
}

/**
 * An in-memory stand-in for the `attests` table, driven by the product's own SQL.
 *
 * Statements are matched on their distinguishing clause rather than replayed by
 * hand, so a predicate that changes shape in src/db.js stops matching here and
 * fails loudly instead of being silently mirrored by a hand-written twin.
 *
 * @returns {{rows: Object[], run: function(string, Array): Promise<Object[]>}}
 */
function makeAttestsTable() {
    const rows = [];
    async function run(sql, args = []) {
        const q = String(sql).replace(/\s+/g, ' ').trim();

        const ins = q.match(/^INSERT INTO attests \(([^)]+)\) VALUES \(([^)]+)\)/i);
        if (ins) {
            const cols = ins[1].split(',').map(s => s.trim());
            const vals = ins[2].split(',').map(s => s.trim());
            const row  = {};
            let next = 0;
            vals.forEach((v, i) => { row[cols[i]] = (v === '?') ? args[next++] : JSON.parse(v); });
            rows.push(row);
            return [];
        }
        if (/^UPDATE attests SET request_status = \?, resolved_block = \?/i.test(q)) {
            const byAction = /WHERE action_index = \?/i.test(q);
            for (const row of rows) {
                const matches = byAction
                    ? Number(row.action_index) === Number(args[2])
                    : row.request_id === args[2] && Number(row.version) === 0;
                if (matches) {
                    row.request_status = args[0];
                    row.resolved_block = args[1];
                }
            }
            return [];
        }
        if (/^UPDATE attests SET/i.test(q)) {
            throw new Error('the UPDATE branch is not exercised by these fixtures');
        }
        // createAttestationRequest's action_index existence probe.
        if (/FROM attests WHERE action_index=\?/i.test(q)) {
            return rows.filter(r => Number(r.action_index) === Number(args[0]));
        }
        // getRelayRequestById: the v3 request_id admission guard.
        if (/WHERE request_id = \? AND version = 0 AND request_status <> 'rejected'/i.test(q)) {
            return rows.filter(r => r.request_id === args[0] && Number(r.version) === 0 &&
                                    r.request_status !== 'rejected')
                       .sort((a, b) => Number(a.action_index) - Number(b.action_index))
                       .slice(0, 1);
        }
        // getRelayRequestByOrigin: the relay-identity admission guard.
        if (/WHERE origin_chain = \? AND origin_action_index = \?/i.test(q)) {
            return rows.filter(r => r.origin_chain === args[0] &&
                                    Number(r.origin_action_index) === Number(args[1]) &&
                                    Number(r.version) === 0 && r.request_status !== 'rejected')
                       .sort((a, b) => Number(a.action_index) - Number(b.action_index))
                       .slice(0, 1);
        }
        if (/SELECT COUNT\(\*\) AS total, COALESCE\(SUM\(CASE WHEN contract_index = \?/i.test(q)) {
            const admitted = rows.filter(r => Number(r.version) === 0 && Number(r.block_index) === Number(args[1]) &&
                Number(r.action_index) < Number(args[2]) && r.request_status !== 'rejected');
            return [{ total: admitted.length,
                by_contract: admitted.filter(r => Number(r.contract_index) === Number(args[0])).length }];
        }
        // getAttestationRequestById: after activation, an admitted row resolves ahead
        // of a historical rejection that named the same public request id.
        if (/FROM attests ar .*WHERE ar\.request_id = \? AND ar\.version = 0/i.test(q)) {
            const found = rows.filter(r => r.request_id === args[0] && Number(r.version) === 0);
            if (/request_status = 'rejected'/i.test(q))
                found.sort((a, b) => Number(a.request_status === 'rejected') -
                    Number(b.request_status === 'rejected') || Number(a.action_index) - Number(b.action_index));
            else found.sort((a, b) => Number(a.action_index) - Number(b.action_index));
            return found.slice(0, 1);
        }
        // createAttestationRequest's single-v0 guard, which is the defect under test.
        if (/FROM attests WHERE request_id=\? AND version=0/i.test(q)) {
            return rows.filter(r => r.request_id === args[0] && Number(r.version) === 0 &&
                (!/request_status <> 'rejected'/i.test(q) || r.request_status !== 'rejected')).slice(0, 1);
        }
        throw new Error('unmapped statement reached the attests fixture: ' + q);
    }
    return { rows, run };
}

let indexer, handler, table, warn;

function setupRelayFixture() {
    indexer = createMockIndexer();
    table   = makeAttestsTable();

    // A real Database, so createAttestationRequest and the two relay lookups are
    // the shipped implementations. The pool is replaced before any connect.
    const db = new Database('127.0.0.1', 3306, 'x', 'u', 'p',
                            { config: indexer.config, util: indexer.util });
    db.pool = { getConnection: sinon.stub().resolves({}) };
    sinon.stub(db, 'doQuery').callsFake(table.run);
    sinon.stub(db, 'doQueryStrict').callsFake(table.run);
    sinon.stub(db, 'createStatus').resolves(1);
    sinon.stub(db, 'getAddressId').resolves(null);

    // Everything the v3 path needs that is not the attests table itself.
    db.getValidatorsByCapability   = sinon.stub().resolves([{ pubkey: PUBKEY_A }]);
    db.getStakeWeightsByCapability = sinon.stub().resolves([{ pubkey: PUBKEY_A, source: 'SA', weight: '100' }]);
    db.hasCapability               = sinon.stub().resolves(true);
    db.getContract                 = sinon.stub().resolves({ contract_index: 5 });
    indexer.indexerDb = db;

    handler = new Attest({
        config: indexer.config, util: indexer.util, mapper: indexer.mapper,
        decoderDb: indexer.decoderDb, indexerDb: db,
        actionExecute: { parse: sinon.stub().resolves() },
        protocolChanges: {
            isDefined: sinon.stub().returns(true), isEnabled: sinon.stub().resolves(true),
        },
    });
    indexer.config['COIN'] = 'BTC';
    indexer.util.resetLists();

    sinon.stub(swq, 'isStakeWeightedQuorumActive').returns(false);
    sinon.stub(ed25519, 'verify').returns(true);
    stubActiveAt(sinon, RELAY_KEY, true);
    // Keep any dropped-row warning out of the suite's output.
    warn = sinon.stub(console, 'warn');
}

// The griefer's wire and then the federation's, in that order, into one table.
async function runGriefThenRelay() {
    const griefData = createBaseData({ ACTION: 'ATTEST', FORMAT: 3,
                                       BLOCK_INDEX: 900000, ACTION_INDEX: 10 });
    await handler.parse(v3Params({ providerId: 'not_a_registered_provider' }), griefData, null);

    const relayData = createBaseData({ ACTION: 'ATTEST', FORMAT: 3,
                                       BLOCK_INDEX: 900001, ACTION_INDEX: 11 });
    await handler.parse(v3Params(), relayData, null);

    return { griefData, relayData };
}

const pendingRows = () => table.rows.filter(r => r.request_status === 'pending');

async function seedHistoricalRefusalThenRelay(refusalIndex, relayIndex) {
    stubActiveAt(sinon, REFUSED_V0_KEY, false);
    const refused = createBaseData({ ACTION: 'ATTEST', FORMAT: 0, IS_EMISSION: false,
                                     BLOCK_INDEX: 899999, ACTION_INDEX: refusalIndex });
    await handler.parse(v0Params(), refused, null);
    stubActiveAt(sinon, REFUSED_V0_KEY, true);
    const admitted = createBaseData({ ACTION: 'ATTEST', FORMAT: 3,
                                      BLOCK_INDEX: 900001, ACTION_INDEX: relayIndex });
    await handler.parse(v3Params(), admitted, null);
    return { refused: table.rows.find(r => Number(r.action_index) === refusalIndex),
             admitted: table.rows.find(r => Number(r.action_index) === relayIndex) };
}

describe('a refused ATTEST v3 and the request_id slot @regression @tier1', function () {
    beforeEach(setupRelayFixture);
    afterEach(function () { sinon.restore(); });

    it('the refusal persists nothing and the honest relay materializes', async function () {
        const { griefData, relayData } = await runGriefThenRelay();

        assert.ok(String(griefData['STATUS']).startsWith('invalid:'),
            'the grief wire is still refused, and its verdict still reaches the action row');
        assert.strictEqual(relayData['STATUS'], 'valid');

        assert.strictEqual(table.rows.length, 1, 'the refusal claimed no slot');
        assert.strictEqual(pendingRows().length, 1, 'the federation relay materialized');
        assert.strictEqual(pendingRows()[0].request_id, REQ_ID);
        assert.strictEqual(Number(pendingRows()[0].action_index), 11);
        assert.strictEqual(pendingRows()[0].origin_chain, 'LTC');
        assert.ok(!warn.getCalls().some(c => String(c.args[0]).includes('duplicate v0 for request_id')),
            'nothing was dropped');
    });

});

describe('a refused ATTEST v0 and the request_id slot @regression @tier1', function () {
    beforeEach(setupRelayFixture);
    afterEach(function () { sinon.restore(); });

    it('the user refusal persists nothing and an honest relay materializes', async function () {
        const griefData = createBaseData({ ACTION: 'ATTEST', FORMAT: 0, IS_EMISSION: false,
                                           BLOCK_INDEX: 900000, ACTION_INDEX: 30 });
        await handler.parse(v0Params(), griefData, null);

        const relayData = createBaseData({ ACTION: 'ATTEST', FORMAT: 3,
                                           BLOCK_INDEX: 900001, ACTION_INDEX: 31 });
        await handler.parse(v3Params(), relayData, null);

        assert.strictEqual(griefData['STATUS'], 'invalid: ATTEST v0 must originate from VM emission');
        assert.strictEqual(relayData['STATUS'], 'valid');
        assert.strictEqual(table.rows.length, 1);
        assert.strictEqual(pendingRows()[0].request_id, REQ_ID);
        assert.strictEqual(Number(pendingRows()[0].action_index), 31);
    });

    it('keeps the rejected audit row below the activation', async function () {
        stubActiveAt(sinon, REFUSED_V0_KEY, false);
        const griefData = createBaseData({ ACTION: 'ATTEST', FORMAT: 0, IS_EMISSION: false,
                                           BLOCK_INDEX: 900000, ACTION_INDEX: 32 });
        await handler.parse(v0Params(), griefData, null);
        assert.strictEqual(table.rows.length, 1);
        assert.strictEqual(table.rows[0].request_status, 'rejected');
        assert.strictEqual(table.rows[0].request_id, REQ_ID);
    });

    it('admits a relay after activation when a historical rejection already holds its id', async function () {
        stubActiveAt(sinon, REFUSED_V0_KEY, false);
        const griefData = createBaseData({ ACTION: 'ATTEST', FORMAT: 0, IS_EMISSION: false,
                                           BLOCK_INDEX: 899999, ACTION_INDEX: 33 });
        await handler.parse(v0Params(), griefData, null);
        assert.strictEqual(table.rows[0].request_status, 'rejected');

        stubActiveAt(sinon, REFUSED_V0_KEY, true);
        const relayData = createBaseData({ ACTION: 'ATTEST', FORMAT: 3,
                                           BLOCK_INDEX: 900001, ACTION_INDEX: 34 });
        await handler.parse(v3Params(), relayData, null);

        assert.strictEqual(relayData['STATUS'], 'valid');
        assert.strictEqual(pendingRows().length, 1, 'the historical refusal did not poison the slot');
        const resolved = await indexer.indexerDb.getAttestationRequestById(REQ_ID, true);
        assert.strictEqual(Number(resolved.action_index), 34, 'request resolution chose the admitted row');
    });

    it('admits a VM emission after activation when a historical rejection already holds its id', async function () {
        const emissionData = createBaseData({ ACTION: 'ATTEST', FORMAT: 0, IS_EMISSION: true,
            EMITTER: 5, ROOT_ACTION_INDEX: 0, EMITTER_PATH: '', EMITTER_POSITION: 0,
            BLOCK_INDEX: 900001, ACTION_INDEX: 36 });
        const requestId = crypto.createHash('sha256').update([
            emissionData['TX_HASH'], emissionData['ROOT_ACTION_INDEX'], emissionData['EMITTER_PATH'],
            emissionData['EMITTER'], emissionData['EMITTER_POSITION']
        ].map(String).join(':')).digest('hex');

        stubActiveAt(sinon, REFUSED_V0_KEY, false);
        const griefData = createBaseData({ ACTION: 'ATTEST', FORMAT: 0, IS_EMISSION: false,
                                           BLOCK_INDEX: 899999, ACTION_INDEX: 35 });
        await handler.parse(v0Params(requestId), griefData, null);

        stubActiveAt(sinon, REFUSED_V0_KEY, true);
        await handler.parse(v0Params(requestId), emissionData, null);

        assert.strictEqual(emissionData['STATUS'], 'valid');
        assert.strictEqual(pendingRows().length, 1, 'the emitted request materialized');
        const resolved = await indexer.indexerDb.getAttestationRequestById(requestId, true);
        assert.strictEqual(Number(resolved.action_index), 36, 'request resolution chose the emitted row');
    });

    it('a terminal response updates only the admitted row and hashes only that flip', async function () {
        const pair = await seedHistoricalRefusalThenRelay(40, 41);
        sinon.stub(handler, 'settleRequestFee').resolves();
        const data = createBaseData({ ACTION: 'ATTEST', FORMAT: 1, REQUEST_ID: REQ_ID,
                                      BLOCK_INDEX: 900002, ACTION_INDEX: 42 });
        await handler.finishChainResponse(Object.assign(pair.admitted, { origin_chain: 'LTC' }),
            data, REQ_ID, 'ok');

        assert.strictEqual(pair.refused.request_status, 'rejected');
        assert.strictEqual(pair.refused.resolved_block, undefined);
        assert.strictEqual(pair.admitted.request_status, 'fulfilled');
        assert.strictEqual(Number(pair.admitted.resolved_block), 900002);

        const state = await collectRequestStatus({
            doQueryStrict: async (sql, args) => /FROM `attests`/.test(sql)
                ? table.rows.filter(r => Number(r.version) === 0 &&
                    Number(r.resolved_block) >= Number(args[0]) && Number(r.resolved_block) <= Number(args[1]))
                    .map(r => ({ action_index: r.action_index, request_status: r.request_status,
                                resolved_block: r.resolved_block }))
                : []
        }, 900002);
        assert.deepStrictEqual(state.attests, [{ action_index: 41, request_status: 'fulfilled',
                                                 resolved_block: 900002 }]);
        assert.strictEqual(indexer.util.getDataHash(state),
            'ca4c64b9cf74f15b5554670ba9ed36b9d73007d1af96eb698f8df1598a549f91');
    });

    it('expiry updates only the admitted row', async function () {
        const pair = await seedHistoricalRefusalThenRelay(50, 51);
        sinon.stub(handler, 'settleRequestFee').resolves();
        sinon.stub(handler, 'chargeExpiryMisses').resolves();
        sinon.stub(handler, 'fireExpiryCallback').resolves();
        indexer.indexerDb.createActionIndex = sinon.stub().resolves(52);
        const data = createBaseData({ ACTION: 'ATTEST', FORMAT: 2, REQUEST_ID: REQ_ID,
                                      BLOCK_INDEX: 900003, IS_SYNTHETIC: true });
        await handler.parse(['2', REQ_ID], data, null);
        assert.strictEqual(pair.refused.request_status, 'rejected');
        assert.strictEqual(pair.admitted.request_status, 'expired');
    });

    it('slash resolves the admitted request snapshot instead of the earlier refusal', async function () {
        await seedHistoricalRefusalThenRelay(60, 61);
        const slot = await resolveAttestSlot(indexer.util, indexer.indexerDb, eq.ENGINE_TAGS.ATTEST,
            REQ_ID, 'response-a', 'response-b', false, true);
        assert.deepStrictEqual(slot, { snapshotBlock: 900001 });
    });

    it('keeps the legacy row-wide terminal flip when the activation is off', async function () {
        const pair = await seedHistoricalRefusalThenRelay(70, 71);
        stubActiveAt(sinon, REFUSED_V0_KEY, false);
        sinon.stub(handler, 'settleRequestFee').resolves();
        const data = createBaseData({ ACTION: 'ATTEST', FORMAT: 1, REQUEST_ID: REQ_ID,
                                      BLOCK_INDEX: 900004, ACTION_INDEX: 72 });
        await handler.finishChainResponse(Object.assign(pair.admitted, { origin_chain: 'LTC' }),
            data, REQ_ID, 'ok');
        assert.strictEqual(pair.refused.request_status, 'fulfilled');
        assert.strictEqual(pair.admitted.request_status, 'fulfilled');
        assert.strictEqual(Number(pair.refused.resolved_block), 900004);
        assert.strictEqual(Number(pair.admitted.resolved_block), 900004);
    });
});

describe('a refused ATTEST v3 and the request_id slot @regression @tier1', function () {
    beforeEach(setupRelayFixture);
    afterEach(function () { sinon.restore(); });

    it('an admitted relay still holds its id against a second admitted one', async function () {
        // The exactly-once rule the flag day must not loosen: withholding refusals is
        // not withholding the guard. A second federation v3 at the same id, admitted on
        // its own wire, is still refused and still persists no second pending row.
        const first = createBaseData({ ACTION: 'ATTEST', FORMAT: 3,
                                       BLOCK_INDEX: 900000, ACTION_INDEX: 20 });
        await handler.parse(v3Params(), first, null);

        const second = createBaseData({ ACTION: 'ATTEST', FORMAT: 3,
                                        BLOCK_INDEX: 900001, ACTION_INDEX: 21 });
        await handler.parse(v3Params({ originAction: 4243 }), second, null);

        assert.strictEqual(first['STATUS'], 'valid');
        assert.strictEqual(second['STATUS'], 'invalid: REQUEST_ID (already present on this chain)');
        assert.strictEqual(pendingRows().length, 1);
    });

});
