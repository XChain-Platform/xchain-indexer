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
 * A message body value inside any number of lists: the verdict is the one it has inside a few,
 * the block is committed and so is the next one, and the hub push carries plain values.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const crypto = require('crypto');
const sinon  = require('sinon');

const abw     = require('../../../../src/actions/attest/attest_batch_wire.js');
const ed25519 = require('../../../../src/consensus/ed25519.js');
const { isAdmissionEra } = require('../../../../src/consensus/gates/mirror_admission_gate.js');
const { textOf, numberOf, jsonOf } = require('../../../../src/util/json_text.js');
const { JSON_TYPES, withValue, batchWires, bodyWires, chainNode, verdictOf, delivered, pollCloses, quiet } = require('../../../helpers/message_body_fixture.js');
const { makeCreateParams } = require('../../actions/bridge/bet.test/helpers/bet_fixtures.js');
const { batchWindow } = require('../../../helpers/attest_batch_rail_fixture.js');

const STRUCTURE = 'invalid: ATTEST_BATCH (structure)';
const ROW_FIELD = 'invalid: ATTEST_BATCH (row-field)';
const UNSIGNED  = 'invalid: insufficient signer stake';
const DEPTHS    = [1, 3, 20000];
const DEEPEST   = DEPTHS[DEPTHS.length - 1];

const HEADER = ['network', 'window_start', 'window_end', 'row_count', 'btc_block_height'].map((f) => [f]);
const SIGNER = [['sigs', 0, 'pubkey'], ['sigs', 0, 'sig']];

const WINDOW  = JSON.parse(abw.buildAttestBatchBody(batchWindow(2), isAdmissionEra));
const SIGNED  = abw.buildAttestBatchCanonical(WINDOW, isAdmissionEra);
const HONEST  = batchWires(WINDOW, WINDOW)[0];
// Text that does not compress, so a body stays inside the inflate ratio.
const PADDING = Array.from({ length: 64 }, (_, i) => crypto.createHash('sha512').update(String(i)).digest('hex')).join('');

const inLists = (value, depth) => '['.repeat(depth) + JSON.stringify(value) + ']'.repeat(depth);
const valueAt = (path) => path.reduce((node, key) => node[key], WINDOW);

// The window's wires with `text` as the JSON of the value at `path`.
function wiresWith(path, text, chunks) {
    const body = Object.assign(withValue(WINDOW, path, '@value@'), { padding: PADDING });
    return bodyWires(WINDOW, JSON.stringify(body).replace('"@value@"', () => text), chunks);
}

// A DOGE node that has taken the untouched window, and the push that window queued.
async function honestNode() {
    quiet();
    sinon.stub(ed25519, 'verify').callsFake((content) => content === SIGNED);
    const node = chainNode('DOGE');
    assert.strictEqual(await verdictOf(node, [HONEST], HONEST), 'valid');
    return { node, honestPush: queuedPush(node) };
}

// The first push queued since the last call, without the fields that name its place.
function queuedPush(node) {
    const push = JSON.parse(node.indexerDb.queuedPushes[0]);
    node.indexerDb.queuedPushes.length = 0;
    return Object.assign(push, { action_index: 0, block_index: 0 });
}

describe('message body value nesting: attestation batch verdicts @regression @tier1', function () {
    this.timeout(60000);

    let node, honestPush;
    beforeEach(async function () { ({ node, honestPush } = await honestNode()); });
    afterEach(function () { sinon.restore(); });

    it('gives a header or signature value one verdict at every depth', async function () {
        for (const path of HEADER.concat(SIGNER))
            for (const depth of DEPTHS) {
                const refused = HEADER.includes(path) ? STRUCTURE : ROW_FIELD;
                assert.strictEqual(await verdictOf(node, wiresWith(path, inLists('other', depth)), HONEST), refused, path + ' wrong ' + depth);
                node.indexerDb.queuedPushes.length = 0;
                assert.strictEqual(await verdictOf(node, wiresWith(path, inLists(valueAt(path), depth)), HONEST), 'valid', path + ' right ' + depth);
                assert.deepStrictEqual(queuedPush(node), honestPush, path + ' push ' + depth);
            }
    });

    it('gives a batch in two chunks the same verdicts and push', async function () {
        for (const path of HEADER.concat(SIGNER)) {
            assert.strictEqual(await verdictOf(node, wiresWith(path, inLists(valueAt(path), DEEPEST), 2), HONEST), 'valid', String(path));
            assert.deepStrictEqual(queuedPush(node), honestPush, String(path));
        }
    });

    it('reads every row field at every depth as a value nobody signed', async function () {
        for (const field of Object.keys(WINDOW.rows[0]))
            for (const depth of DEPTHS)
                assert.strictEqual(await verdictOf(node, wiresWith(['rows', 0, field], inLists('x', depth)), HONEST), UNSIGNED, field + ' ' + depth);
    });

    for (const coin of ['BTC', 'LTC'])
        it('keeps the wrong-chain verdict at every depth on ' + coin, async function () {
            const other = chainNode(coin);
            for (const path of HEADER.concat(SIGNER, [['rows', 0, 'meta']]))
                assert.strictEqual(await verdictOf(other, wiresWith(path, inLists(valueAt(path), DEEPEST)), HONEST),
                    'invalid: ATTEST v5 (batches ride the DOGE rail)', String(path));
        });
});

describe('message body value nesting: attestation batch hub push @regression @tier1', function () {
    this.timeout(60000);

    let node, honestPush;
    beforeEach(async function () { ({ node, honestPush } = await honestNode()); });
    afterEach(function () { sinon.restore(); });

    it('queues a signed row value as it is, at every depth', async function () {
        ed25519.verify.callsFake(() => true);
        for (const depth of DEPTHS) {
            node.indexerDb.queuedPushes.length = 0;
            assert.strictEqual(await verdictOf(node, wiresWith(['rows', 0, 'meta'], inLists('x', depth)), HONEST), 'valid');
            assert.ok(node.indexerDb.queuedPushes[0].includes('"meta":' + inLists('x', depth) + ','), String(depth));
        }
    });

    it('leaves members nobody signed out of the push, at every depth', async function () {
        for (const path of [['extra'], ['rows', 0, 'extra'], ['sigs', 0, 'extra']])
            for (const depth of DEPTHS) {
                node.indexerDb.queuedPushes.length = 0;
                assert.strictEqual(await verdictOf(node, wiresWith(path, inLists('x', depth)), HONEST), 'valid', path + ' ' + depth);
                assert.deepStrictEqual(queuedPush(node), honestPush, path + ' ' + depth);
            }
    });

    it('queues an unsigned admission height as the number the hub reads', async function () {
        assert.ok(!('admit_block_btc' in WINDOW.rows[0]), 'the window is from before the admission era');
        for (const [text, sent] of [['7', 7], ['"7"', '7'], ['null', null], ['{}', null], ['{"toString":1}', null]]
            .concat(DEPTHS.map((depth) => [inLists(7, depth), 7]))) {
            node.indexerDb.queuedPushes.length = 0;
            assert.strictEqual(await verdictOf(node, wiresWith(['rows', 0, 'admit_block_btc'], text), HONEST), 'valid');
            assert.strictEqual(queuedPush(node).rows[0].admit_block_btc, sent, text.slice(0, 20));
        }
    });
});

describe('message body value nesting: poll callback parameters @regression @tier1', function () {
    this.timeout(60000);

    beforeEach(quiet);
    afterEach(function () { sinon.restore(); });

    for (const coin of ['BTC', 'LTC', 'DOGE'])
        it('delivers a parameter as its text at every depth on ' + coin, async function () {
            for (const delayed of [false, true])
                for (const depth of DEPTHS) {
                    // Keep this value-decoding test below the contract-work cutoff. The
                    // cutoff behavior itself is covered by contract_work_slices.test.js.
                    const node = chainNode(coin, { network: 'mainnet', height: 0 });
                    const args = await delivered(node, pollCloses(node, '["first",' + inLists('last', depth) + ']', delayed));
                    assert.deepStrictEqual(args, ['first', 'last'], depth + (delayed ? ' delayed' : ''));
                }
        });
});

describe('message body value nesting: bet DETAILS @regression @tier1', function () {
    beforeEach(quiet);
    afterEach(function () { sinon.restore(); });

    const betWire = (json) => ['BET'].concat(makeCreateParams({ OUTCOMES: 'yes,no', DETAILS: Buffer.from(json).toString('base64') })).join('|');
    const HONEST_BET = betWire('{"outcomes":["yes","no"]}');

    for (const coin of ['BTC', 'LTC', 'DOGE'])
        it('refuses nesting past the cap without walking further on ' + coin, async function () {
            const node = chainNode(coin), bet = node.actions.actionBet, cap = bet.config['MAX_BET_DETAILS_DEPTH'];
            const depth = sinon.spy(bet, 'jsonDepth');
            for (const lists of [1, cap - 1, cap, cap + 1, 100]) {
                const status = await verdictOf(node, [betWire('{"a":' + inLists(7, lists) + '}')], HONEST_BET);
                assert.strictEqual(status, lists < cap - 1 ? 'valid' : 'invalid: DETAILS (json shape)', String(lists));
            }
            assert.ok(depth.args.every(([, at]) => at === undefined || at <= cap + 1), 'no walk past the cap');
        });
});

describe('message body value readers @regression @tier1', function () {
    const attempt = (read, other) => { try { return read(); } catch (e) { return other; } };

    it('answer as String, Number and JSON.stringify do', function () {
        const values = JSON_TYPES.map(([, value]) => value);
        const lists  = values.concat(values.map((value) => [1, value, [value, null]]), values.map((value) => ({ a: value, b: [value] })));
        for (const value of lists) {
            const name = JSON.stringify(value);
            assert.strictEqual(textOf(value), attempt(() => String(value), null), name);
            assert.ok(Object.is(numberOf(value), attempt(() => Number(value), NaN)), name);
            assert.strictEqual(jsonOf(value), name);
        }
    });

    it('write outbox values that are not JSON as JSON.stringify does', function () {
        for (const value of [undefined, { a: undefined, b: 1 }, [undefined], { at: new Date(0), raw: Buffer.from('a') }, NaN, { n: NaN }])
            assert.strictEqual(jsonOf(value), JSON.stringify(value));
    });

    it('answer at every depth', function () {
        for (const depth of DEPTHS) {
            const text = inLists(7, depth), value = JSON.parse(text);
            assert.deepStrictEqual([textOf(value), numberOf(value), jsonOf(value)], ['7', 7, text]);
            assert.strictEqual(textOf(JSON.parse(inLists({ toString: 1 }, depth))), null);
        }
    });
});
