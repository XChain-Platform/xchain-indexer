/*********************************************************************
 *
 * Copyright (c) 2025-2026 Dankest, LLC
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

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { getTestConfig } = require('../../../fixtures/config.js');
const { mysqlDdlToSqlite } = require('../../../helpers/sqlAnchorDb.js');
const Database = require('../../../../src/db');
const Utility = require('../../../../src/utility');
const gateRegistry = require('../../../../src/consensus/gate_registry.js');
const launchSet = require('../../../../src/consensus/gates/launch_validator_set.js');

const SQL_DIR = path.join(__dirname, '..', '..', '..', '..', 'src', 'sql');
const TABLES = [
    'index_statuses', 'index_addresses', 'index_pubkeys', 'stakes', 'delegations',
    'stake_key_revocations', 'capability_slash_debits', 'capability_slash_events'
];
const CAPABILITY = 'attestation';
const CAPABILITIES = ['price', 'cross_chain', 'oracle_publish', 'attestation', 'full_node'];
const GENESIS = 980200;
const ALLOWED = '61bbd679551e9c61e5a60efb21cb4014b26d4d58f331687c1f436b1604278bb3';
const OUTSIDER = 'ff'.repeat(32);

function makeDb(network, fullRoster = false){
    const { DatabaseSync } = require('node:sqlite');
    const sql = new DatabaseSync(':memory:');
    for(const table of TABLES){
        const ddl = fs.readFileSync(path.join(SQL_DIR, table + '.sql'), 'utf8').split('\n')
            .filter(line => !/^\s*CREATE\s+(UNIQUE\s+)?INDEX/i.test(line)).join('\n')
            .replace(/CHARACTER SET \w+ COLLATE \w+/gi, '').replace(/ENUM\([^)]*\)/gi, 'TEXT');
        sql.exec(mysqlDdlToSqlite(ddl));
    }
    sql.prepare('INSERT INTO index_statuses (status) VALUES (?)').run('valid');
    sql.prepare('INSERT INTO index_addresses (address) VALUES (?)').run('source-one');
    const pubkeys = fullRoster ? launchSet.launchValidatorPubkeys().concat(OUTSIDER) : [ALLOWED, OUTSIDER];
    for(const pubkey of pubkeys)
        sql.prepare('INSERT INTO index_pubkeys (pubkey) VALUES (?)').run(pubkey);
    const stake = sql.prepare(
        'INSERT INTO stakes (action_index, source_id, version, signing_pubkey_id, amount, status_id, block_index, activation_block) VALUES (?, 1, 1, ?, ?, 1, ?, ?)');
    if(fullRoster){
        for(let i = 0; i < pubkeys.length; i++)
            stake.run(i + 1, i + 1, '10000', GENESIS, GENESIS);
    } else {
        stake.run(1, 1, '1000', GENESIS, GENESIS);
        stake.run(2, 2, '5000', GENESIS, GENESIS);
    }

    const config = getTestConfig();
    config.NETWORK = network;
    config.COIN = 'BTC';
    config.STAKING = Object.assign({}, config.STAKING, {
        CAPABILITIES: Object.fromEntries((fullRoster ? CAPABILITIES : [CAPABILITY])
            .map(capability => [capability, { MIN_STAKE: '1000' }]))
    });
    config.VALIDATOR_QUERY_LIMIT = 1000;
    const db = new Database('127.0.0.1', 3306, 'launch_validator_set', 'u', 'p', {
        config, util: new Utility(config)
    });
    db.doQuery = async (query, args) => sql.prepare(query.replace(/ COLLATE \w+/g, ''))
        .all(...(args || [])).map(row => Object.assign({}, row));
    return { db, sql };
}

async function qualification(db, height){
    const set = await db.getValidatorsByCapability(CAPABILITY, height);
    const weights = await db.getStakeWeightsByCapability(CAPABILITY, height);
    return {
        set,
        weights,
        count: await db.getActiveCapabilityCount(CAPABILITY, height),
        allowed: await db.hasCapability(ALLOWED, CAPABILITY, height),
        outsider: await db.hasCapability(OUTSIDER, CAPABILITY, height),
        ownAllowed: await db.getEffectiveStakeByPubkey(ALLOWED, height),
        ownOutsider: await db.getEffectiveStakeByPubkey(OUTSIDER, height),
        activeSet: await db.getActiveValidators(height),
        activeWeights: await db.getActiveStakeWeights(height),
    };
}

describe('mainnet launch validator set @regression @tier1', function(){
    it('pins the five launch keys and activates at mainnet BTC genesis only', function(){
        assert.deepStrictEqual(launchSet.launchValidatorPubkeys(), [
            ALLOWED,
            '561d8500315b6b6d08d43008bd53b63362f7bf8e29d8a84a7cca4d13df1cda82',
            '3e57aea273a4dd4b8a437b5adc063a30430c5690f43f549d38051e04f20e2a3c',
            '7c5bc075de5a401873efc349696d8d448e37430d3d4b0a0b5e0cee4a50d53005',
            '7c0ed53b32fde969a44e03e6538f95994de32c27ecdb69409a287e5e3026ca36',
        ]);
        assert.strictEqual(launchSet.isLaunchValidatorSetActive({ NETWORK: 'mainnet' }, GENESIS - 1), false);
        assert.strictEqual(launchSet.isLaunchValidatorSetActive({ NETWORK: 'mainnet' }, GENESIS), true);
        assert.strictEqual(launchSet.isLaunchValidatorSetActive({ NETWORK: 'testnet' }, GENESIS), false);
        assert.strictEqual(launchSet.isLaunchValidatorSetActive({ NETWORK: 'regtest' }, GENESIS), false);
    });

    it('fails closed on an unparseable mainnet height and stays open on test networks', function(){
        const unknownHeights = [null, undefined, NaN, Infinity, -Infinity, '', 'unknown', Symbol('height')];
        for(const height of unknownHeights){
            assert.strictEqual(launchSet.isLaunchValidatorSetActive({ NETWORK: 'mainnet' }, height), true);
            assert.strictEqual(launchSet.isLaunchValidatorSetActive({ NETWORK: 'testnet' }, height), false);
            assert.strictEqual(launchSet.isLaunchValidatorSetActive({ NETWORK: 'regtest' }, height), false);
        }
    });

    it('records an outsider stake but excludes it from sets, weights and divisors', async function(){
        const { db, sql } = makeDb('mainnet');
        assert.strictEqual(Number(sql.prepare('SELECT COUNT(*) AS n FROM stakes').get().n), 2);
        const result = await qualification(db, GENESIS);
        assert.deepStrictEqual(result.set.map(row => [row.pubkey, row.amount]), [[ALLOWED, '1000']]);
        assert.deepStrictEqual(result.weights.map(row => [row.pubkey, row.weight]), [[ALLOWED, '1000']]);
        assert.strictEqual(result.count, 1);
        assert.strictEqual(result.allowed, true);
        assert.strictEqual(result.outsider, false);
        assert.strictEqual(result.ownAllowed.amount, '1000');
        assert.strictEqual(result.ownOutsider, null);
        assert.deepStrictEqual(result.activeSet.map(row => row.pubkey), [ALLOWED]);
        assert.deepStrictEqual(result.activeWeights.map(row => [row.pubkey, row.weight]), [[ALLOWED, '1000']]);
    });

    it('keeps a sixth well-funded validator out at every ruled height for every capability', async function(){
        const { db } = makeDb('mainnet', true);
        const launchKeys = launchSet.launchValidatorPubkeys().slice().sort();
        const heights = [982499, 982499 + 1, 1100000, gateRegistry.UNARMED - 1];
        for(const height of heights){
            for(const capability of CAPABILITIES){
                const selected = await db.getValidatorsByCapability(capability, height);
                assert.deepStrictEqual(selected.map(row => row.pubkey).sort(), launchKeys,
                    capability + ' at ' + height + ' must contain only the five launch validators');
                assert.strictEqual(selected.some(row => row.pubkey === OUTSIDER), false,
                    capability + ' at ' + height + ' admitted the sixth validator');
            }
        }
    });

    it('leaves testnet qualification open', async function(){
        const { db } = makeDb('testnet');
        const result = await qualification(db, GENESIS);
        assert.deepStrictEqual(result.set.map(row => row.pubkey), [ALLOWED, OUTSIDER]);
        assert.deepStrictEqual(result.weights.map(row => [row.pubkey, row.weight]), [
            [ALLOWED, '6000'], [OUTSIDER, '6000']
        ]);
        assert.strictEqual(result.count, 2);
        assert.strictEqual(result.outsider, true);
    });

    it('filters mirrored set, count, weight and membership reads', async function(){
        const calls = [];
        const mirror = {
            doQueryStrict: async (query, args) => {
                calls.push({ query, args });
                return query.includes('COUNT(') ? [{ cnt: 0 }] : [];
            }
        };
        const view = {
            config: { NETWORK: 'mainnet', COIN: 'LTC', VALIDATOR_QUERY_LIMIT: 1000 },
            assertCapabilityProofNotHeld(){},
            mirrorDb(){ return mirror; },
        };
        await Database.prototype.getCapabilitySnapshotWeights.call(view, CAPABILITY, GENESIS);
        await Database.prototype.getCapabilitySnapshotValidators.call(view, CAPABILITY, GENESIS);
        await Database.prototype.getCapabilitySnapshotCount.call(view, CAPABILITY, GENESIS);
        assert.strictEqual(calls.length, 3);
        for(const call of calls){
            assert.ok(call.query.includes('signing_pubkey IN (?, ?, ?, ?, ?)'));
            assert.deepStrictEqual(call.args.slice(-5), launchSet.launchValidatorPubkeys());
        }
        assert.strictEqual(await Database.prototype.isPubkeyInCapabilitySnapshot.call(
            view, OUTSIDER, CAPABILITY, GENESIS), false);
        assert.strictEqual(calls.length, 3);
    });

    it('opens qualification at a fixture lift height', async function(){
        const registry = gateRegistry.registry;
        const base = registry.getReadOverlay();
        registry.setReadOverlay((key, value) => {
            let read = base(key, value);
            if(key !== 'launch_validator_set.LAUNCH_VALIDATOR_SET_LIFT_HEIGHT') return read;
            return Object.freeze(Object.assign({}, read, { mainnet: GENESIS + 2,
                'BTC:mainnet': GENESIS + 2 }));
        });
        try {
            const { db } = makeDb('mainnet');
            assert.deepStrictEqual((await qualification(db, GENESIS + 1)).set.map(row => row.pubkey), [ALLOWED]);
            assert.deepStrictEqual((await qualification(db, GENESIS + 2)).set.map(row => row.pubkey), [ALLOWED, OUTSIDER]);
        } finally {
            registry.setReadOverlay(base);
        }
    });
});
