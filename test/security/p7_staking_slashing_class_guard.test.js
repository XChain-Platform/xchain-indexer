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
 * Pattern P7 class guard. Enumerate the production slash membership
 * registry and prove every source-weighted family burns the source that
 * supplied the vote, including the whole-federation config family.
 *
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const sinon = require('sinon');
const Database = require('../../src/db/index.js');
const Slash = require('../../src/actions/slash/index.js');
const eq = require('../../src/consensus/equivocation_header.js');
const { CONFIG_CAPABILITY, ENGINE_CAPABILITY } = require('../../src/actions/slash/proof_wire.js');
const { createMockIndexer, createBaseData } = require('../fixtures/mocks.js');

const SOURCE_ID = 42;
const FLOOR = 5000n;
const PRIMARY_STAKE = 5000n;
const SECONDARY_STAKE = 5n;
const SOURCE_WEIGHT = PRIMARY_STAKE + SECONDARY_STAKE;

function genKey(){
    const pair = crypto.generateKeyPairSync('ed25519');
    const der = pair.publicKey.export({ format: 'der', type: 'spki' });
    return { privateKey: pair.privateKey, pubkey: Buffer.from(der.slice(-32)).toString('hex') };
}

function signedParams(engine, capability, offender, candidate){
    const msgA = eq.buildEquivCanonical(engine, candidate.round, 0, candidate.left);
    const msgB = eq.buildEquivCanonical(engine, candidate.round, 0, candidate.right);
    const sign = msg => crypto.sign(null, Buffer.from(msg), offender.privateKey).toString('hex');
    return ['0', capability, offender.pubkey,
        Buffer.from(msgA).toString('base64url'), sign(msgA),
        Buffer.from(msgB).toString('base64url'), sign(msgB)];
}

function makeStakeSchema(primary, offender){
    return {
        addresses: [{ id: SOURCE_ID, address: 'source-a' }],
        pubkeys: [{ id: 101, pubkey: primary.pubkey }, { id: 102, pubkey: offender.pubkey }],
        stakes: [
            { source_id: SOURCE_ID, signing_pubkey_id: 101, amount: PRIMARY_STAKE,
                status_id: 1, activation_block: 1, deactivation_block: null },
            { source_id: SOURCE_ID, signing_pubkey_id: 102, amount: SECONDARY_STAKE,
                status_id: 1, activation_block: 1, deactivation_block: null },
        ],
    };
}

function stakeSqlPlan(sql){
    const addressJoin = sql.match(/JOIN\s+index_addresses\s+sa\s+ON\s+sa\.id\s*=\s*([a-z0-9_.]+)/i);
    const keyBranch = sql.match(/SELECT\s+s2\.source_id[\s\S]*?FROM\s+stakes\s+s2([\s\S]*?)\bUNION\b/i);
    assert.ok(addressJoin, 'weight SQL must join a source address');
    assert.ok(keyBranch, 'weight SQL must expand a qualifying source into its keys');
    const having = keyBranch[1].match(/\bHAVING\b[\s\S]*?>=\s*([0-9.]+)?/i);
    return { addressId: addressJoin[1].toLowerCase(), keyFloor: having ?
        BigInt(String(having[1] || FLOOR)) : null };
}

function activeRows(schema, validId, blockIndex){
    return schema.stakes.filter(row => row.status_id === validId &&
        row.activation_block <= blockIndex &&
        (row.deactivation_block === null || row.deactivation_block > blockIndex));
}

function grouped(rows, keyOf){
    const groups = new Map();
    for(const row of rows){
        const key = keyOf(row);
        const group = groups.get(key) || { rows: [], total: 0n };
        group.rows.push(row);
        group.total += BigInt(row.amount);
        groups.set(key, group);
    }
    return groups;
}

function executeStakeWeightSql(sql, args, schema){
    const plan = stakeSqlPlan(sql);
    const rows = activeRows(schema, Number(args[0]), Number(args[1]));
    const sources = grouped(rows, row => row.source_id);
    const keys = grouped(rows, row => row.source_id + ':' + row.signing_pubkey_id);
    const floor = BigInt(String(args[3]));
    const result = [];
    for(const [sourceId, source] of sources){
        if(source.total < floor) continue;
        for(const key of keys.values()){
            if(key.rows[0].source_id !== sourceId ||
               (plan.keyFloor !== null && key.total < plan.keyFloor)) continue;
            const pubkeyId = key.rows[0].signing_pubkey_id;
            const addressId = plan.addressId === 'q.source_id' ? sourceId : pubkeyId;
            const address = schema.addresses.find(row => row.id === addressId);
            const pubkey = schema.pubkeys.find(row => row.id === pubkeyId);
            if(address && pubkey) result.push({ pubkey: pubkey.pubkey,
                source: address.address, weight: String(source.total), _sr: 1 });
        }
    }
    return result;
}

async function proofCandidate(handler, engine, registryCapability){
    const universal = '100|side|100|100|x|x|x|x|x|100|side';
    const candidates = [
        { round: '100', left: '{"round":1,"btc_block_height":100,"side":"left"}',
            right: '{"round":1,"btc_block_height":100,"side":"right"}' },
        { round: '100', left: 'ATTEST|RELAY_REQUEST|id|100|left',
            right: 'ATTEST|RELAY_REQUEST|id|100|right' },
        { round: '100', left: universal.replaceAll('side', 'left'),
            right: universal.replaceAll('side', 'right') },
        { round: '100|1|2', left: universal.replaceAll('side', 'left'),
            right: universal.replaceAll('side', 'right') },
    ];
    for(const candidate of candidates){
        const slot = await handler.resolveSlot(engine, candidate.round, candidate.left,
            candidate.right, true, true, true, true);
        if(!slot.error) return { candidate, capability: slot.capability || registryCapability };
    }
    assert.fail(engine + ' has no proof shape accepted by the production slot resolver');
}

function makeDatabase(config, offender, observed){
    const db = Object.create(Database.prototype);
    db.config = config;
    db.getStatusId = sinon.stub().resolves(1);
    db.doQuery = async function(sql, args){
        const rows = executeStakeWeightSql(sql, args, observed.schema);
        observed.queries.push({ sql, args });
        observed.rows = rows;
        return rows;
    };
    db.getAddressId = sinon.stub().callsFake(async address => address === 'source-a' ? SOURCE_ID : 1);
    db.getOrCreatePubkeyId = sinon.stub().resolves(7);
    db.hasCapabilitySlashEvent = sinon.stub().resolves(false);
    db.getStakeSourceForDelegatedPubkey = sinon.stub().resolves(null);
    db.slashCapabilityStake = sinon.stub().callsFake(async (...args) => {
        observed.ownerSourceId = args[4];
        return { total: String(SOURCE_WEIGHT), releases: [{ address: 'source-a', amount: String(SOURCE_WEIGHT) }] };
    });
    db.createCapabilitySlashEvent = sinon.stub().callsFake(async row => { observed.event = row; });
    db.createDebit = sinon.stub().resolves();
    db.createCredit = sinon.stub().resolves();
    db.createEscrow = sinon.stub().resolves();
    db.updateBalances = sinon.stub().resolves();
    db.updateTokens = sinon.stub().resolves();
    return db;
}

function makeHandler(capabilities, offender, observed){
    const indexer = createMockIndexer();
    indexer.config.GAS = 'XCHAIN';
    indexer.config.STAKING = { CAPABILITIES: Object.fromEntries(
        capabilities.map(capability => [capability, { MIN_STAKE: String(FLOOR) }])) };
    const db = makeDatabase(indexer.config, offender, observed);
    const actions = {
        config: indexer.config, util: indexer.util, mapper: indexer.mapper,
        decoderDb: indexer.decoderDb, indexerDb: db,
        protocolChanges: { isEnabled: sinon.stub().resolves(true) },
    };
    const handler = new Slash(actions);
    indexer.util.resetLists();
    return { handler, db };
}

describe('Pattern P7 staking and slashing class guard @security @tier1', function () {
    it('drives every registered slash engine through real slot and weight resolution', async function () {
        const registryEntries = Object.entries(ENGINE_CAPABILITY);
        const capabilities = [...new Set(registryEntries.map(([, capability]) => capability))]
            .filter(capability => capability !== CONFIG_CAPABILITY);
        const driven = [], overrides = [];
        assert.ok(registryEntries.some(([, capability]) => capability === CONFIG_CAPABILITY),
            'production registry must expose the config family');

        for(const [engine, registryCapability] of registryEntries){
            const offender = genKey();
            const primary = genKey();
            const observed = { primary, queries: [], rows: [], ownerSourceId: null, event: null,
                schema: makeStakeSchema(primary, offender) };
            const { handler, db } = makeHandler(capabilities, offender, observed);
            const proof = await proofCandidate(handler, engine, registryCapability);
            const data = createBaseData({ ACTION: 'SLASH', FORMAT: 0, COIN: 'BTC',
                BLOCK_INDEX: 200, ACTION_INDEX: 999 });

            await handler.parse(signedParams(engine, proof.capability, offender, proof.candidate), data, null);

            driven.push(engine);
            if(proof.capability !== registryCapability) overrides.push(engine);
            assert.equal(data.STATUS, 'valid', engine + ' was not slashable');
            assert.equal(observed.queries.length, 1, engine + ' did not execute one weight query');
            assert.ok(observed.rows.some(row => row.pubkey === offender.pubkey &&
                row.source === 'source-a' && row.weight === String(SOURCE_WEIGHT)),
            engine + ' SQL did not admit the below-floor secondary key by its source aggregate');
            assert.equal(observed.ownerSourceId, SOURCE_ID, engine + ' burned a key instead of its source');
            assert.equal(observed.event.AMOUNT, String(SOURCE_WEIGHT));
            if(proof.capability === CONFIG_CAPABILITY)
                assert.equal(db.getActiveStakeWeights, Database.prototype.getActiveStakeWeights);
            else
                assert.equal(db.getStakeWeightsByCapability, Database.prototype.getStakeWeightsByCapability);
        }
        assert.equal(driven.length, registryEntries.length, 'every registry engine must run');
        assert.deepEqual(driven, registryEntries.map(([engine]) => engine));
        assert.ok(overrides.length > 0, 'a production slot capability override must run');
    });
});
