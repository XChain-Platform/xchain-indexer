// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const sinon = require('sinon');
const registry = require('../../../../src/consensus/gate_registry');
const supplyRules = require('../../../../src/actions/issue/supply_rules');
const editRules = require('../../../../src/actions/issue/edit_rules');
const writer = require('../../../../src/db/tokens/token_writer');
const { normalizeDataValues } = require('../../../../src/db/database/normalize');
const { buildIssue, makeData, makeFormat0Params } = require('../../actions/token/issue.test/helpers/fixture');

const KEY = 'issue_decimals_storage_activation.ISSUE_DECIMALS_STORAGE_ACTIVATION';

function buildStorage(network = 'regtest', existing = false){
    const world = buildIssue();
    const db = world.indexer.indexerDb;
    world.handler.config = { ...world.handler.config, NETWORK: network };
    db.config = world.handler.config;
    db.util = world.handler.util;
    db.normalizeDataValues = normalizeDataValues;
    db.createToken = sinon.spy(async data => writer.createToken.call(db, data));
    db.doQuery.callsFake(async query => query.startsWith('SELECT') && existing ? [{ id: 1 }] : []);
    return { ...world, db };
}

async function parseDecimals(world, value, existing = false){
    const data = makeData({ BLOCK_INDEX: 100 });
    if(existing){
        world.db.getTokenInfo.resolves({ TICK: 'TEST', OWNER: data.SOURCE, SUPPLY: '0', DECIMALS: '0' });
    }
    const params = makeFormat0Params({ DECIMALS: value, MAX_SUPPLY: '', MAX_MINT: '' });
    await world.handler.parse(params, data, null);
    return world.db.createIssue.firstCall.args[0].STATUS;
}

async function supplyVerdict(value, extra = {}){
    const { handler } = buildStorage();
    const ctx = { data: { DECIMALS: value, BLOCK_INDEX: 0 }, tokenInfo: null, error: null, ...extra };
    await supplyRules.validateSupplyFields.call(handler, ctx);
    editRules.validateStoredDecimals.call(handler, ctx);
    return ctx.error;
}

afterEach(() => sinon.restore());

describe('ISSUE decimal storage verdicts @regression @tier1', function(){
    it('has no registry row for the decimal storage check', function(){
        assert.throws(() => registry.get(KEY), registry.RegistryMissError);
    });

    for(const value of ['.0', '.1', '.2', '.3', '.4', '.5', '.6', '.7', '.8', '.9']){
        it('rejects ' + value + ' as a DECIMALS format error', async function(){
            assert.strictEqual(await supplyVerdict(value), 'invalid: DECIMALS (format)');
        });
    }

    for(const value of ['0', '8', '18', '1.', '0.', '+1', '-0', null, '', 'abc']){
        it('preserves the storage conversion verdict for ' + JSON.stringify(value), async function(){
            assert.strictEqual(await supplyVerdict(value), null);
        });
    }

    it('preserves earlier errors and range precedence', async function(){
        assert.strictEqual(await supplyVerdict('19'), 'invalid: DECIMALS (min/max)');
        assert.strictEqual(await supplyVerdict('.5', { error: 'invalid: prior' }), 'invalid: prior');
        assert.strictEqual(await supplyVerdict('8', { tokenInfo: { SUPPLY: '1', DECIMALS: '0' } }),
            'invalid: DECIMALS (locked)');
    });
});

describe('ISSUE decimal storage handler and writer @regression @tier1', function(){
    for(const existing of [false, true]){
        for(const value of ['.5', '.0']){
            it('refuses ' + value + ' before the token write, existing=' + existing, async function(){
                const world = buildStorage('regtest', existing);
                assert.strictEqual(await parseDecimals(world, value, existing), 'invalid: DECIMALS (format)');
                assert.strictEqual(world.db.createToken.callCount, 0);
                assert.strictEqual(world.db.doQuery.callCount, 0);
            });
        }

        it('guards a direct writer bypass before interning or querying, existing=' + existing, async function(){
            const { db } = buildStorage('regtest', existing);
            await assert.rejects(db.createToken({ DECIMALS: '.5', BLOCK_INDEX: 0 }),
                /createToken: DECIMALS does not parse to an integer/);
            assert.strictEqual(db.createTicker.callCount, 0);
            assert.strictEqual(db.createAddress.callCount, 0);
            assert.strictEqual(db.doQuery.callCount, 0);
        });

        for(const value of ['0', '8', '18', '1.', '0.', '+1', '-0', '', null]){
            it('binds the historical integer for ' + JSON.stringify(value) + ', existing=' + existing, async function(){
                const world = buildStorage('regtest', existing);
                assert.strictEqual(await parseDecimals(world, value, existing), 'valid');
                const [query, args] = world.db.doQuery.lastCall.args;
                assert.ok(query.includes(existing ? 'UPDATE' : 'INSERT INTO'));
                assert.strictEqual(args[2], value === '' || value === null ? 0 : parseInt(value));
                assert.ok(args.every(arg => !Number.isNaN(arg)));
            });
        }
    }
});

describe('ISSUE decimal storage on live networks and locked tokens @regression @tier1', function(){
    it('keeps the locked-decimals rejection ahead of the storage check', async function(){
        const makeLocked = () => {
            const world = buildStorage('mainnet', true);
            world.db.getTokenInfo.resolves({
                TICK: 'TEST', OWNER: makeData().SOURCE, SUPPLY: '1', DECIMALS: '0'
            });
            return world;
        };
        const world = makeLocked();
        assert.strictEqual(await parseDecimals(world, '.5'), 'invalid: DECIMALS (locked)');
        assert.strictEqual(world.db.createToken.callCount, 0);
    });

    for(const network of ['mainnet', 'testnet']){
        for(const existing of [false, true]){
            it('refuses .5 before the token write on ' + network + ', existing=' + existing,
                async function(){
                    const world = buildStorage(network, existing);
                    assert.strictEqual(await parseDecimals(world, '.5', existing), 'invalid: DECIMALS (format)');
                    assert.strictEqual(world.db.createToken.callCount, 0);
                    assert.strictEqual(world.db.doQuery.callCount, 0);
                });
        }
    }

    it('refuses a direct .0 write at a negative block index before any query', async function(){
        const { db } = buildStorage();
        await assert.rejects(db.createToken({ DECIMALS: '.0', BLOCK_INDEX: -1 }),
            /createToken: DECIMALS does not parse to an integer/);
        assert.strictEqual(db.doQuery.callCount, 0);
    });
});
