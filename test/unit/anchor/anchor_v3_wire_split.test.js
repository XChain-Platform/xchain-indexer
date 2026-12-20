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
 ********************************************************************/

'use strict';

const assert = require('assert');
const sinon = require('sinon');
const fixture = require('../../fixtures/anchor_canonical_vectors.json');
const { splitV3Wire } = require('../../../src/actions/anchor/v3/v3_wire.js');
const { foldArchiveReason } = require('../../../src/actions/anchor/v3/v3_archive_check.js');
const gateRegistry = require('../../../src/consensus/gate_registry.js');

const SECTION_FIELDS = [
    'chain', 'block_index', 'block_hash', 'ledger_hash', 'actions_hash',
    'contract_hash', 'checkpoint_seq', 'snapshot_block', 'state_root',
    'state_root_version', 'block_merkle_root', 'block_merkle_version'
];
const ARCHIVE_FIELDS = [
    ['WRAPPER_SECTION_INDEX', 'wrapper_section_index'],
    ['MATCH_BATCH_SEQ', 'match_batch_seq'],
    ['MATCH_COUNT', 'match_count'],
    ['BATCH_CRC32', 'batch_crc32'],
    ['TOTAL_CHUNKS', 'total_chunks'],
    ['ARCHIVE_B64', 'archive_b64']
];

function paramsFor(name){
    return fixture.vectors[name].split('|').slice(1);
}

function rootParams(){
    const params = paramsFor('v3_no_archive');
    const archiveCountIndex = params.length - 7;
    params[archiveCountIndex] = '2';
    params.splice(archiveCountIndex + 1, 0,
        '0', '42', '10', '2', 'a'.repeat(64));
    return params;
}

function expectedSection(section){
    const fields = SECTION_FIELDS.map((name) => String(section[name]));
    fields.push(String(section.validator_signatures.length));
    const signatures = [...section.validator_signatures].sort((a, b) => a.pubkey.localeCompare(b.pubkey));
    for(const signature of signatures)
        fields.push(signature.pubkey, signature.sig);
    return fields;
}

function expectedAttestationTail(signatures){
    const fields = [String(signatures.length)];
    for(const signature of signatures)
        fields.push(signature.pubkey, signature.sig);
    return fields;
}

function fixtureArray(bundleName, field){
    const bundle = fixture.fixture[bundleName];
    if(Array.isArray(bundle[field])) return bundle[field];
    assert.strictEqual(bundle[field], `same as bundle_v3.${field}`);
    return fixture.fixture.bundle_v3[field];
}

function assertBundleFields(actual, bundleName){
    const bundle = fixture.fixture[bundleName];
    const sections = fixtureArray(bundleName, 'sections');
    const attestations = fixtureArray(bundleName, 'attest_sigs');
    assert.strictEqual(actual.header.NETWORK, bundle.network);
    assert.strictEqual(actual.header.SNAPSHOT_BLOCK, String(bundle.snapshot_block));
    assert.strictEqual(actual.header.SECTION_COUNT, String(sections.length));
    assert.strictEqual(actual.sections.length, sections.length);
    const wireSections = [...sections].sort((a, b) => a.chain.localeCompare(b.chain));
    wireSections.forEach((section, index) => {
        assert.deepStrictEqual(actual.sections[index], expectedSection(section));
    });
    assert.strictEqual(actual.ARCHIVE_COUNT, String(bundle.archive_count));
    assert.strictEqual(actual.PUBLISHER, bundle.publisher);
    assert.deepStrictEqual(actual.attestationTail, expectedAttestationTail(attestations));
}

describe('ANCHOR v3 wire splitter', function () {
    it('splits the frozen archive-bearing vector field by field', function () {
        const bundle = fixture.fixture.bundle_v3;
        const actual = splitV3Wire(paramsFor('v3'));
        assertBundleFields(actual, 'bundle_v3');
        assert.ok(actual.archive);
        for(const [wireName, fixtureName] of ARCHIVE_FIELDS)
            assert.strictEqual(actual.archive[wireName], String(bundle[fixtureName]));
    });

    it('splits the frozen archive-free vector without consuming its publisher tail', function () {
        const bundle = fixture.fixture.bundle_v3_no_archive;
        const actual = splitV3Wire(paramsFor('v3_no_archive'));
        assertBundleFields(actual, 'bundle_v3_no_archive');
        assert.strictEqual(actual.archive, null);
    });
});

describe('ANCHOR v3 wire splitter', function () {
    afterEach(function () { sinon.restore(); });
    it('refuses ARCHIVE_COUNT 2 below the gate', function () {
        const parsed = splitV3Wire(rootParams());
        sinon.stub(gateRegistry, 'activeAt').returns(false);
        assert.strictEqual(foldArchiveReason(
            { config: { NETWORK: 'regtest', COIN: 'DOGE' } }, parsed.archive,
            { BLOCK_INDEX: 99, SNAPSHOT_BLOCK: 199 }), 'invalid: ARCHIVE_COUNT');
    });

    it('accepts ARCHIVE_COUNT 2 above both plane gates', function () {
        const parsed = splitV3Wire(rootParams());
        sinon.stub(gateRegistry, 'activeAt').returns(true);
        assert.strictEqual(parsed.ARCHIVE_COUNT, '2');
        assert.deepStrictEqual(parsed.archive, {
            WRAPPER_SECTION_INDEX: '0', MATCH_BATCH_SEQ: '42', ROW_COUNT: '10',
            MATCH_COUNT: '2', ROW_ROOT: 'a'.repeat(64)
        });
        assert.strictEqual(foldArchiveReason(
            { config: { NETWORK: 'regtest', COIN: 'DOGE' } }, parsed.archive,
            { BLOCK_INDEX: 100, SNAPSHOT_BLOCK: 200 }), null);
    });

    for(const inactiveCoin of ['DOGE', 'BTC'])
        it('refuses ARCHIVE_COUNT 2 below the ' + inactiveCoin + ' plane gate', function () {
            const parsed = splitV3Wire(rootParams());
            sinon.stub(gateRegistry, 'activeAt').callsFake((key, network, coin) =>
                coin !== inactiveCoin);
            assert.strictEqual(foldArchiveReason(
                { config: { NETWORK: 'regtest', COIN: 'DOGE' } }, parsed.archive,
                { BLOCK_INDEX: 100, SNAPSHOT_BLOCK: 200 }), 'invalid: ARCHIVE_COUNT');
        });
});

describe('ANCHOR v3 wire splitter', function () {
    it('refuses a wrapper index outside the section range', function () {
        const params = paramsFor('v3');
        const archiveCountIndex = paramsFor('v3_no_archive').length - 7;
        params[archiveCountIndex + 1] = params[3];
        assert.deepStrictEqual(splitV3Wire(params), { error: 'invalid: WRAPPER_SECTION_INDEX' });
    });

    it('accepts SECTION_COUNT 0 without trying to read a chain section', function () {
        const publisher = fixture.fixture.bundle_v3.publisher;
        const actual = splitV3Wire(['3', 'regtest', '100', '0', '0', publisher, '0']);
        assert.deepStrictEqual(actual.sections, []);
        assert.strictEqual(actual.header.SECTION_COUNT, '0');
        assert.strictEqual(actual.archive, null);
    });

    it('refuses archive fields when ARCHIVE_COUNT is 0', function () {
        const params = paramsFor('v3');
        const archiveCountIndex = paramsFor('v3_no_archive').length - 7;
        params[archiveCountIndex] = '0';
        assert.deepStrictEqual(splitV3Wire(params), { error: 'invalid: ARCHIVE_COUNT' });
    });

    it('refuses missing archive fields when ARCHIVE_COUNT is 1', function () {
        const params = paramsFor('v3_no_archive');
        const archiveCountIndex = params.length - 7;
        params[archiveCountIndex] = '1';
        assert.deepStrictEqual(splitV3Wire(params), { error: 'invalid: ARCHIVE_COUNT' });
    });
});
