/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC, https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available; contact
 * legal@dankest.llc.
 *
 **********************************************************************
 *
 * Every message body field given a value of every JSON type, on all three chains, through
 * whole blocks: the action gets a verdict, its block is committed and so is the next one.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const sinon  = require('sinon');

const abw     = require('../../../../src/actions/attest/attest_batch_wire.js');
const ed25519 = require('../../../../src/consensus/ed25519.js');
const { isAdmissionEra } = require('../../../../src/consensus/gates/mirror_admission_gate.js');
const { JSON_TYPES, withValue, batchWires, chainNode, verdictOf, delivered, pollCloses, quiet } = require('../../../helpers/message_body_fixture.js');
const { batchWindow } = require('../../../helpers/attest_batch_rail_fixture.js');
const { makeCreateParams, b64 } = require('../../actions/bridge/bet.test/helpers/bet_fixtures.js');

const CHAINS = ['BTC', 'LTC', 'DOGE'];

const STRUCTURE = 'invalid: ATTEST_BATCH (structure)';
const ROW_FIELD = 'invalid: ATTEST_BATCH (row-field)';
const BODY_JSON = 'invalid: ATTEST_BATCH (body-json)';
const UNSIGNED  = 'invalid: insufficient signer stake';
const MISMATCH  = 'invalid: DETAILS (outcomes mismatch)';
const COMPLETED = ' (stamped on batch completion)';

// The window the quorum signed, in the row field set its own height calls for.
const WINDOW = JSON.parse(abw.buildAttestBatchBody(batchWindow(2), isAdmissionEra));
const SIGNED = abw.buildAttestBatchCanonical(WINDOW, isAdmissionEra);

// One verdict per JSON type for the body field at `path`, plus the field left out.
async function batchVerdicts(coin, path, chunks) {
    const out = {}, node = chainNode(coin);
    for (const [name, value] of JSON_TYPES.concat([['missing', undefined]]))
        out[name] = await verdictOf(node, batchWires(WINDOW, withValue(WINDOW, path, value), chunks),
                                    batchWires(WINDOW, WINDOW)[0]);
    return out;
}

function expected(verdict, exceptions = {}) {
    const out = {};
    for (const [name] of JSON_TYPES) out[name] = verdict;
    return Object.assign(out, { missing: verdict }, exceptions);
}

// The signature check answers for the signed text only, so an altered body reads as unsigned.
function signedWindowOnly() {
    quiet();
    sinon.stub(ed25519, 'verify').callsFake((content) => content === SIGNED);
}

describe('message body value types: attestation batch @regression @tier1', function () {
    this.timeout(60000);

    beforeEach(signedWindowOnly);
    afterEach(function () { sinon.restore(); });

    for (const field of ['network', 'window_start', 'window_end', 'row_count', 'btc_block_height'])
        it('refuses a wrong type in ' + field, async function () {
            assert.deepStrictEqual(await batchVerdicts('DOGE', [field]), expected(STRUCTURE));
        });

    for (const field of ['pubkey', 'sig'])
        it('refuses a wrong type in a signature ' + field, async function () {
            assert.deepStrictEqual(await batchVerdicts('DOGE', ['sigs', 0, field]), expected(ROW_FIELD));
        });

    it('keeps the present verdict for every type in every row field', async function () {
        for (const field of Object.keys(WINDOW.rows[0]))
            assert.deepStrictEqual(await batchVerdicts('DOGE', ['rows', 0, field]),
                expected(UNSIGNED, { missing: ROW_FIELD }), field);
    });

    for (const coin of ['BTC', 'LTC'])
        it('keeps the wrong-chain verdict for every type on ' + coin, async function () {
            const rail = 'invalid: ATTEST v5 (batches ride the DOGE rail)';
            for (const path of [['network'], ['window_start'], ['window_end'], ['row_count'], ['btc_block_height'],
                                ['rows', 0, 'meta'], ['sigs', 0, 'pubkey'], ['sigs', 0, 'sig']])
                assert.deepStrictEqual(await batchVerdicts(coin, path), expected(rail), path.join('.'));
        });
});

describe('message body value types: attestation batch lists and spellings @regression @tier1', function () {
    this.timeout(60000);

    beforeEach(signedWindowOnly);
    afterEach(function () { sinon.restore(); });

    it('keeps the present verdict for every type of rows, sigs, one row and one signature entry', async function () {
        const lists = { 'empty list': UNSIGNED, 'list': ROW_FIELD, 'list of lists': ROW_FIELD,
                        'object in a list': ROW_FIELD, 'object with a toString key in a list': ROW_FIELD };
        assert.deepStrictEqual(await batchVerdicts('DOGE', ['sigs']), expected(STRUCTURE, lists));
        const count = 'invalid: ATTEST_BATCH (row-count)';
        assert.deepStrictEqual(await batchVerdicts('DOGE', ['rows']), expected(STRUCTURE,
            { 'empty list': count, 'list': ROW_FIELD, 'list of lists': ROW_FIELD,
              'object in a list': count, 'object with a toString key in a list': count }));
        const node = chainNode('DOGE');
        for (const list of ['rows', 'sigs'])
            for (const [name, value] of JSON_TYPES)
                assert.strictEqual(await verdictOf(node,
                    batchWires(WINDOW, withValue(WINDOW, [list, 0], value)), batchWires(WINDOW, WINDOW)[0]),
                    ROW_FIELD, list + ' entry: ' + name);
    });

    it('keeps the present verdict for every type of the body itself', async function () {
        const node = chainNode('DOGE');
        for (const [name, value] of JSON_TYPES) {
            const isObject = value !== null && typeof value === 'object' && !Array.isArray(value);
            assert.strictEqual(await verdictOf(node, batchWires(WINDOW, value), batchWires(WINDOW, WINDOW)[0]),
                isObject ? STRUCTURE : BODY_JSON, name);
        }
    });

    it('still accepts the right value spelled as a string or alone in a list', async function () {
        const node = chainNode('DOGE');
        const paths = [['network'], ['window_start'], ['window_end'], ['row_count'], ['btc_block_height'],
                       ['sigs', 0, 'pubkey'], ['sigs', 0, 'sig']];
        for (const path of paths) {
            const right = path.reduce((node, key) => node[key], WINDOW);
            for (const value of [right, String(right), [right], [[String(right)]]])
                assert.strictEqual(await verdictOf(node, batchWires(WINDOW, withValue(WINDOW, path, value)),
                    batchWires(WINDOW, WINDOW)[0]), 'valid', path.join('.') + ' ' + JSON.stringify(value));
        }
    });

    it('gives a batch in two chunks the same verdicts', async function () {
        for (const field of ['network', 'window_start', 'window_end', 'row_count', 'btc_block_height'])
            assert.deepStrictEqual(await batchVerdicts('DOGE', [field], 2), expected(STRUCTURE + COMPLETED), field);
        for (const field of ['pubkey', 'sig'])
            assert.deepStrictEqual(await batchVerdicts('DOGE', ['sigs', 0, field], 2), expected(ROW_FIELD + COMPLETED), field);
    });
});

describe('message body value types: bet DETAILS outcomes @regression @tier1', function () {
    this.timeout(60000);

    beforeEach(quiet);
    afterEach(function () { sinon.restore(); });

    const betWire = (outcomes, labels = 'yes,no') =>
        ['BET'].concat(makeCreateParams({ OUTCOMES: labels, DETAILS: b64({ title: 'T', outcomes }) })).join('|');

    for (const coin of CHAINS) {
        it('refuses a wrong type of outcomes, or of one outcome, on ' + coin, async function () {
            const node = chainNode(coin);
            for (const [name, value] of JSON_TYPES) {
                assert.strictEqual(await verdictOf(node, [betWire(value)], betWire(['yes', 'no'])), MISMATCH, name);
                assert.strictEqual(await verdictOf(node, [betWire(['yes', value])], betWire(['yes', 'no'])),
                    MISMATCH, 'one outcome: ' + name);
            }
        });

        it('still accepts an outcome whose text is its label on ' + coin, async function () {
            const node = chainNode(coin);
            for (const [value, labels] of [[['yes'], 'yes,no'], [' yes ', 'yes,no'], [7, '7,no'], [true, 'true,no'],
                                           [null, 'null,no'], [{ a: 1 }, '[object Object],no']])
                assert.strictEqual(await verdictOf(node, [betWire([value, 'no'], labels)], betWire(['yes', 'no'])),
                    'valid', JSON.stringify(value));
        });
    }
});

const readable = (value) => !JSON.stringify(value).includes('"toString"');

// A pending request that expires in the block being run, through its real expiry handler.
function requestExpires(node, action, params) {
    const id = 'c'.repeat(64);
    const request = { request_id: id, call_id: id, provider_id: 'http_get', contract_index: 5, target_chain: 'BTC',
                      request_status: 'pending', callback_method: 'onAnswer', callback_params_json: params };
    Object.assign(node.indexerDb, {
        getCrossChainCallRequestById: async () => request, updateCrossChainCallRequestStatus: async () => {},
    });
    return async (blk) => {
        const data = { BLOCK_INDEX: blk.blockToParse, BLOCK_TIME: 1700000000, ACTION_INDEX: 9,
                       CALL_ID: id, IS_SYNTHETIC: true, FORMAT: 2 };
        if (action === 'XCALL') await node.actions.actionXcall.parse([2, id], data, null);
        else await node.actions.actionAttest.fireExpiryCallback(request, data);
    };
}

describe('message body value types: callback parameters @regression @tier1', function () {
    this.timeout(60000);

    beforeEach(quiet);
    afterEach(function () { sinon.restore(); });

    for (const coin of CHAINS) {
        it('delivers a poll callback for every parameter type on ' + coin, async function () {
            for (const delayed of [false, true])
                for (const [name, value] of JSON_TYPES) {
                    // Keep this value-decoding test below the contract-work cutoff. The
                    // cutoff behavior itself is covered by contract_work_slices.test.js.
                    const node = chainNode(coin, { network: 'mainnet', height: 0 });
                    const args = await delivered(node, pollCloses(node, JSON.stringify(['first', value]), delayed));
                    // Unreadable parameters leave the callback its fixed arguments only.
                    assert.deepStrictEqual(args, readable(value) ? ['first', String(value)] : ['0', ''],
                        name + (delayed ? ', delayed' : ''));
                }
        });

        it('keeps the present outcome of an attestation and a cross-chain call callback on ' + coin, async function () {
            for (const action of ['ATTEST', 'XCALL'])
                for (const [name, value] of JSON_TYPES) {
                    const node = chainNode(coin);
                    const args = await delivered(node, requestExpires(node, action, JSON.stringify(['first', value])));
                    assert.deepStrictEqual(args, readable(value) ? ['first', String(value)] : 'no callback',
                        action + ' ' + name);
                }
        });
    }
});
