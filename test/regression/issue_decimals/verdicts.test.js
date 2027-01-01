// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const sinon = require('sinon');
const issueRoot = '../../../src/actions/issue/';
const editRules = require(issueRoot + 'edit_rules');
const writer = require('../../../src/db/tokens/token_writer');
const { normalizeDataValues } = require('../../../src/db/database/normalize');
const { buildIssue, makeData, makeFormat0Params } = require('../../unit/actions/token/issue.test/helpers/fixture');

function buildWorld(network, existing = false, token = {}){
    const world = buildIssue();
    const db = world.indexer.indexerDb;
    world.handler.config = { ...world.handler.config, NETWORK: network };
    world.handler.util.config = { ...world.handler.util.config, NETWORK: network };
    Object.assign(db, { config: world.handler.config, util: world.handler.util, normalizeDataValues });
    db.createToken = sinon.spy(async data => writer.createToken.call(db, data));
    db.doQuery.callsFake(async sql => sql.startsWith('SELECT') && existing ? [{ id: 1 }] : []);
    if(existing)
        db.getTokenInfo.resolves({ TICK: 'TEST', OWNER: makeData().SOURCE, SUPPLY: '0', DECIMALS: '0', ...token });
    return { ...world, db };
}

async function parse(world, fields = {}, data = {}){
    const row = makeData({ BLOCK_INDEX: 100, BLOCK_TIME: 1700000000, ...data });
    const params = makeFormat0Params({ MAX_SUPPLY: '', MAX_MINT: '', DECIMALS: '.5', ...fields });
    await world.handler.parse(params, row, null);
    return row.STATUS;
}

function snapshot(world){
    const calls = {};
    for(const [key, value] of Object.entries(world.db)){
        if(typeof value.getCalls === 'function')
            calls[key] = value.getCalls().map(call => call.args);
    }
    calls.mappings = world.handler.mapper.createMappings.getCalls().map(call => call.args);
    return Buffer.from(JSON.stringify(calls));
}

function integerReferenceWriter(){
    const filename = require.resolve('../../../src/db/tokens/token_writer');
    const source = fs.readFileSync(filename, 'utf8');
    const anchor = "const { checkedDecimals } = require('./decimal_value');";
    assert.strictEqual(source.split(anchor).length, 2);
    const conversion = 'const checkedDecimals = (db, data) => !db.util.isNull(data.DECIMALS) && ' +
        'db.util.isNumeric(data.DECIMALS) ? parseInt(data.DECIMALS) : 0;';
    const reference = new Module(filename, module);
    reference.filename = filename;
    reference.paths = module.paths;
    reference._compile(source.replace(anchor, conversion), filename);
    return reference.exports;
}

afterEach(() => sinon.restore());

describe('ISSUE decimal storage final verdict preservation @regression @tier1', function(){
    it('keeps the storage check after every existing rule and immediately before recording', function(){
        const source = fs.readFileSync(require.resolve(issueRoot + 'index'), 'utf8');
        assert.match(source, /validateStoredMintWindow.call\(this, ctx\);\s*editRules.validateStoredDecimals.call\(this, ctx\);\s*\/\/[^\n]*\n\s*let status = await settle.recordIssue.call\(this, ctx\);/);
    });

    it('never reads or changes a context that already has an error', function(){
        const ctx = { error: 'invalid: prior', get data(){ throw new Error('read rejected data'); } };
        editRules.validateStoredDecimals.call({}, ctx);
        assert.strictEqual(ctx.error, 'invalid: prior');
    });

    it('records each preceding rule error unchanged through the actual handler', async function(){
        const source = fs.readFileSync(require.resolve(issueRoot + 'index'), 'utf8');
        const imports = new Map([...source.matchAll(/const (\w+)\s*= require\('\.\/([^']+)'\)/g)]
            .map(match => [match[1], require(issueRoot + match[2])]));
        const rules = [...source.matchAll(/(\w+)\.(\w+)\.call\(this, ctx\)/g)]
            .filter(match => /^(validate|count|price)/.test(match[2]) && match[2] !== 'validateStoredDecimals');
        assert.strictEqual(rules.length, 25, 'the preceding rule selection must be complete');
        for(const [, part, name] of rules){
            const marker = 'invalid: prior ' + name;
            const rulesPart = imports.get(part);
            const original = rulesPart[name];
            sinon.stub(rulesPart, name).callsFake(function(ctx){
                const result = original.call(this, ctx);
                if(result && typeof result.then === 'function')
                    return result.then(() => { ctx.error = marker; });
                ctx.error = marker;
                return result;
            });
            try {
                const world = buildWorld('mainnet');
                assert.strictEqual(await parse(world), marker, name);
                assert.strictEqual(world.db.createIssue.firstCall.args[0].STATUS, marker, name);
                assert.strictEqual(world.db.createToken.callCount, 0, name);
            } finally { sinon.restore(); }
        }
    });
});

const refusals = [
    { status: 'invalid: DECIMALS (locked)', token: { SUPPLY: '1' } },
    { status: 'invalid: issued by another address', token: { OWNER: 'other' } },
    { status: 'invalid: LOCK_MAX_SUPPLY (no max supply)', fields: { LOCK_MAX_SUPPLY: '1' } },
    { status: 'invalid: TRANSFER (bad address)', fields: { TRANSFER: 'bad' } },
    { status: 'invalid: LOCK_MINT (locked)', token: { LOCK_MINT: '1' }, fields: { LOCK_MINT: '0' } },
    { status: 'invalid: DECIMALS (min/max)', fields: { DECIMALS: '19' } },
    { status: 'invalid: insufficient funds (FEE)', data: { BLOCK_INDEX: 900000 } },
    { status: 'invalid: CALLBACK_BLOCK (format)', fields: { CALLBACK_BLOCK: '0x7fffffff' } }
];

describe('ISSUE decimal storage recorded rejection controls @regression @tier1', function(){
    for(const network of ['mainnet', 'testnet']){
        for(const fixture of refusals){
            it(network + ' preserves ' + fixture.status, async function(){
                const world = buildWorld(network, !!fixture.token, fixture.token);
                assert.strictEqual(await parse(world, fixture.fields, fixture.data), fixture.status);
                const actual = snapshot(world);
                const baseline = buildWorld(network, !!fixture.token, fixture.token);
                const stub = sinon.stub(editRules, 'validateStoredDecimals');
                try {
                    assert.strictEqual(await parse(baseline, fixture.fields, fixture.data), fixture.status);
                    assert.deepStrictEqual(actual, snapshot(baseline));
                } finally { stub.restore(); }
            });
        }
    }
});

describe('ISSUE decimal storage integer byte identity @regression @tier1', function(){
    const integers = Array.from({ length: 19 }, (_, value) => String(value));
    const groups = [
        ['0 to 6', integers.slice(0, 7)],
        ['7 to 12', integers.slice(7, 13)],
        ['13 to 18', integers.slice(13)],
        ['other spellings', ['1.', '0.', '+1', '-0', '08', '', null]]
    ];
    for(const network of ['mainnet', 'testnet', 'regtest']){
        for(const existing of [false, true]){
            for(const [label, values] of groups){
                it(network + ' preserves integer records and query bytes for ' + label + ', existing=' + existing, async function(){
                    const reference = integerReferenceWriter();
                    for(const value of values){
                        const actual = buildWorld(network, existing);
                        assert.strictEqual(await parse(actual, { DECIMALS: value }), 'valid');
                        const baseline = buildWorld(network, existing);
                        baseline.db.createToken = sinon.spy(async data => reference.createToken.call(baseline.db, data));
                        const stub = sinon.stub(editRules, 'validateStoredDecimals');
                        try {
                            assert.strictEqual(await parse(baseline, { DECIMALS: value }), 'valid');
                            assert.deepStrictEqual(snapshot(actual), snapshot(baseline), String(value));
                        } finally { sinon.restore(); }
                    }
                });
            }
        }
    }
});

describe('ISSUE decimal storage unconditional guards @regression @tier1', function(){
    for(const network of ['mainnet', 'testnet', 'regtest']){
        it(network + ' guards direct token writes without a block index', async function(){
            const { db } = buildWorld(network);
            await assert.rejects(db.createToken({ DECIMALS: '.5' }), /does not parse to an integer/);
            assert.strictEqual(db.doQuery.callCount, 0);
            assert.strictEqual(db.createTicker.callCount, 0);
            assert.strictEqual(db.createAddress.callCount, 0);
        });
    }
});

describe('ISSUE decimal storage ordering negative control @regression @tier1', function(){
    it('detects an early storage rule replacing a recorded locked status', async function(){
        const supplyRules = require(issueRoot + 'supply_rules');
        const original = supplyRules.validateSupplyFields;
        sinon.stub(supplyRules, 'validateSupplyFields').callsFake(async function(ctx){
            editRules.validateStoredDecimals.call(this, ctx);
            await original.call(this, ctx);
        });
        const world = buildWorld('mainnet', true, { SUPPLY: '1' });
        const status = await parse(world);
        assert.strictEqual(status, 'invalid: DECIMALS (format)');
        assert.notStrictEqual(status, 'invalid: DECIMALS (locked)');
        assert.strictEqual(world.db.createToken.callCount, 0);
    });
});
