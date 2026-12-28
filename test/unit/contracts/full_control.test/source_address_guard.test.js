'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { util, BASE } = require('../controller_enforcement.test/helpers/controller_fixture');
const { DECISIONS, outflowSites } = require('./helpers/outflow_decisions.js');
const { ROUTES } = require('./helpers/outflow_routes.js');

const ACTIONS = path.resolve(__dirname, '../../../../src/actions');
const PROTOCOL_CHANGES = path.resolve(__dirname, '../../../../src/protocol_changes/changes_5.js');

function addressDb(effective){
    return {
        config: { GAS_SCHEDULE: { VM_GUARD_GAS_CEILING: 200000 }, GAS_PRICE: '0.00001', GAS: 'XCHAIN' },
        getAddressId: async () => 1,
        getEffectiveAddressControllerForGuard: async () => effective
    };
}

function actionHarness(active, guardResult, calls){
    return {
        protocolChanges: { isEnabled: async name => name === 'ADDRESS_CONTROLLER_FULL_CONTROL' ? active : true },
        actionExecute: { runControllerGuard: async request => { calls.push(request); return guardResult; } }
    };
}

function opts(actionType, actionClass){
    return {
        actionType, actionClass, tick: 'AAA', from: 'addr1', to: 'addr2', amount: '1',
        data: Object.assign({}, BASE), gasInfo: null, gasBalances: {}, priorGuardFee: 0
    };
}

describe('full-control source address guard', function () {
    const routes = [
        ['AIRDROP', 'transfer'], ['DIVIDEND', 'transfer'], ['SWEEP', 'transfer'],
        ['DESTROY', 'burn'], ['ORDER_CREATE', 'trade'], ['SWAP_CREATE', 'trade'],
        ['DISPENSER_CREATE', 'trade'], ['DISPENSER_REFILL', 'trade'],
        ['STAKE_CAPABILITY', 'stake'], ['STAKE_CONTRACT', 'stake'], ['BET', 'stake'],
        ['VOTE', 'stake'], ['MINT', 'mint'], ['SWEEP_OWNERSHIP', 'ownership'],
        ['XBRIDGE_LOCK', 'transfer'], ['XBRIDGE_BURN', 'burn']
    ];
    for(const [actionType, actionClass] of routes){
        it(actionType + ' is byte-inert below its activation gate', async function () {
            const calls = [];
            const result = await util.maybeRunFullControlAddressGuard(
                actionHarness(false, null, calls), addressDb({ contract_index: 9 }), opts(actionType, actionClass));
            assert.deepStrictEqual(result, { error: null, guardFee: 0, payoutLegs: null });
            assert.strictEqual(calls.length, 0);
        });

        it(actionType + ' allows and bills through the shared guard path', async function () {
            const calls = [];
            const result = await util.maybeRunFullControlAddressGuard(
                actionHarness(true, { allow: true, reason: null, gasBilled: 100 }, calls),
                addressDb({ contract_index: 9 }), opts(actionType, actionClass));
            assert.strictEqual(result.error, null);
            assert.strictEqual(calls.length, 1);
            assert.strictEqual(calls[0].controllerIndex, 9);
        });

        it(actionType + ' refuses through the shared fail-closed path', async function () {
            const result = await util.maybeRunFullControlAddressGuard(
                actionHarness(true, { allow: false, reason: 'source refused', gasBilled: 0 }, []),
                addressDb({ contract_index: 9 }), opts(actionType, actionClass));
            assert.strictEqual(result.error, 'source refused');
            assert.strictEqual(result.guardFee, 0);
        });
    }

    it('reserves prior guard gas before the source controller ceiling', async function () {
        const calls = [];
        const request = opts('AIRDROP', 'transfer');
        request.gasInfo = { TICK_ID: 7 };
        request.gasBalances = { 7: '2.5' };
        request.priorGuardFee = '1';
        const result = await util.maybeRunFullControlAddressGuard(
            actionHarness(true, { allow: true, reason: null, gasBilled: 0 }, calls),
            addressDb({ contract_index: 9 }), request);
        assert.strictEqual(result.error, 'insufficient funds (guard gas)');
        assert.strictEqual(calls.length, 0);
    });

    it('uses the v1.0.13 public instants and is genesis-active on regtest', function () {
        const source = fs.readFileSync(PROTOCOL_CHANGES, 'utf8');
        assert.match(source, /\['ADDRESS_CONTROLLER_FULL_CONTROL', '0\.2\.0', 1798632000, 1798520400, 0, 0, 0, 0\]/);
    });
});

function jsFiles(dir){
    const out = [];
    for(const entry of fs.readdirSync(dir, { withFileTypes: true })){
        const full = path.join(dir, entry.name);
        if(entry.isDirectory()) out.push(...jsFiles(full));
        else if(entry.isFile() && entry.name.endsWith('.js')) out.push(full);
    }
    return out;
}

describe('source debit decision scan', function () {
    it('requires a recorded controller decision for every source debit or escrow file', function () {
        this.timeout(30000);
        const found = jsFiles(ACTIONS).filter(file => {
            const source = fs.readFileSync(file, 'utf8');
            return /\b(?:debits|escrows)\.push\([\s\S]{0,300}?\[['"]SOURCE['"]\]/.test(source);
        }).map(file => path.relative(ACTIONS, file)).sort();
        const undecided = found.filter(file => !DECISIONS[file]);
        assert.deepStrictEqual(undecided, [], 'new source debit or escrow needs a full-control decision');
        for(const file of found)
            assert.ok(DECISIONS[file].why.length > 10, 'source-outflow decision needs a reason: ' + file);
    });

    it('pins every debit, escrow and deed statement to a recorded decision', function () {
        const counted = {};
        for(const file of jsFiles(ACTIONS)){
            const sites = outflowSites(fs.readFileSync(file, 'utf8'));
            if(sites > 0) counted[path.relative(ACTIONS, file)] = sites;
        }
        const decided = Object.fromEntries(Object.entries(DECISIONS).map(([file, entry]) => [file, entry.sites]));
        assert.deepStrictEqual(counted, decided, 'an outflow statement was added or moved without a full-control decision');
    });

    it('sees a new outflow however it is spelled and ignores a commented one', function () {
        const spellings = [
            "debits.push([tick, amount, data['SOURCE']]);", 'debits.push([tick, amount, owner]);',
            'ctx.escrows.push([tick, amount, payer]);', "let debits  = [[gas, fee, data['FEE_PAYER']]];",
            'await db.createDebit(index, tick, amount, address);', 'await db.createEscrow(index, tick, amount, address);',
            'await this.util.transferTokenOwnership(db, mapper, data, tick, from, to);',
            'await db.setTokenEscrow(tick, index);', "data['OWNER'] = destination;"
        ];
        for(const line of spellings) assert.strictEqual(outflowSites(line), 1, line);
        assert.strictEqual(outflowSites("// debits.push([tick, 1, a]);\n/* escrows.push([tick, 1, a]); */"), 0);
        assert.strictEqual(outflowSites("if(data['OWNER'] == source) credits.push([tick, 1, a]);"), 0);
    });

});

describe('source debit decision scan', function () {
    it('backs every covered decision with a route proven over its handler', function () {
        const names = new Set(ROUTES.map(route => route.name));
        const used = new Set();
        for(const [file, entry] of Object.entries(DECISIONS)){
            assert.strictEqual(entry.kind === 'covered', Array.isArray(entry.routes), file);
            for(const name of entry.routes || []){
                assert.ok(names.has(name), file + ' names an unproven route: ' + name);
                used.add(name);
            }
        }
        const combined = 'ISSUE mint supply with ownership transfer';
        assert.deepStrictEqual([...names].filter(name => !used.has(name)), [combined], 'every route belongs to a decision');
    });

    it('leaves no bindable class without a guarded route', function () {
        const classes = new Set(ROUTES.flatMap(route => route.runs.map(run => run[1])));
        assert.deepStrictEqual([...classes].sort(), ['burn', 'mint', 'ownership', 'stake', 'trade', 'transfer']);
    });

    it('keeps unbind and escrow-return handlers outside the new guard', function () {
        const unbind = fs.readFileSync(path.join(ACTIONS, 'address.js'), 'utf8');
        assert.doesNotMatch(unbind, /maybeRunFullControlAddressGuard/);
        for(const rel of ['order_expire/settle.js', 'swap_expire/settle.js', 'dispenser_expire/settle.js',
            'order_match/settle.js', 'swap_match/settle.js']){
            assert.doesNotMatch(fs.readFileSync(path.join(ACTIONS, rel), 'utf8'),
                /maybeRunFullControlAddressGuard/, rel + ' must release accepted escrow without a new guard');
        }
    });
});
