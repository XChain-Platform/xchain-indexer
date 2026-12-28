'use strict';

process.env.INDEXER_COIN = process.env.INDEXER_COIN || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const assert = require('assert');
const sinon = require('sinon');
const { getLogger } = require('../../../../src/observability/index.js');
const contractWork = require('../../../../src/consensus/contract_work_limit.js');
const { makeVenue, dispenseData, statuses, seedLedger } =
    require('../../db/markets/dispenser_value_accounting.test/helpers/venue.js');

describe('bounded dispenser matching @regression @tier1', function(){
    this.timeout(120000);
    beforeEach(function(){ sinon.stub(getLogger(), 'info'); });
    afterEach(function(){ sinon.restore(); });

    function writeSnapshot(venue){
        return { tables: venue.calls.tables, events: venue.calls.events, closes: venue.calls.closes };
    }

    async function runPayments(venue, payments){
        let errors = [];
        for(let makeData of payments){
            try {
                await venue.dispense.parse(null, makeData(), false);
                errors.push(null);
            } catch(error){
                errors.push(error.message);
            }
        }
        return { errors, writes: writeSnapshot(venue) };
    }

    it('shares action numbering between a closing DISPENSE and the next DISPENSE', async function(){
        const opts = {
            dispenserIds: [500, 501],
            dispenserForId: id => ({ GIVE_REMAINING: id === 500 ? '10' : '20' }),
            counterStart: 1000,
        };
        const current = makeVenue(Object.assign({}, opts, { bulkWrites: true }));
        const staged = makeVenue(Object.assign({}, opts, { bulk: false }));
        const makeData = () => dispenseData({ ACTION: 'DISPENSE', ACTION_INDEX: 999, COIN_AMOUNT: '2.00000000' });
        const actual = await runPayments(current, [makeData]);
        const expected = await runPayments(staged, [makeData]);
        assert.deepStrictEqual(actual, expected);
        assert.deepStrictEqual(expected.writes.tables.dispenses.map(row => row.ACTION_INDEX), [999, 1001]);
        assert.strictEqual(expected.writes.closes[0].ACTION_INDEX, 1000);
    });

    it('keeps every staged write and write order in 5,000 randomized cases', async function(){
        let seed = 0x5eed1234;
        const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0);
        let coverage = {
            allEmpty: 0, firstEmpty: 0, middleEmpty: 0, lastEmpty: 0,
            severalEmpty: 0, noneEmpty: 0, twoPayments: 0, send: 0,
            batch: 0, contract: 0, oracle: 0, wrongPayment: 0, closeFailure: 0,
        };
        for(let i = 0; i < 5000; i++){
            const count = i % 250 === 0 ? 200 : 1 + (next() % 6);
            const ids = Array.from({ length: count }, (_, n) => 500 + n);
            const emptyMode = i % 6;
            coverage[['allEmpty', 'firstEmpty', 'middleEmpty', 'lastEmpty',
                'severalEmpty', 'noneEmpty'][emptyMode]]++;
            const emptyAt = id => {
                let offset = id - 500;
                if(emptyMode === 0) return true;
                if(emptyMode === 1) return offset === 0;
                if(emptyMode === 2) return offset === Math.floor(count / 2);
                if(emptyMode === 3) return offset === count - 1;
                if(emptyMode === 4) return offset % 2 === 0;
                return false;
            };
            const oracle = i % 13 === 0;
            if(oracle) coverage.oracle++;
            const remainingById = new Map(ids.map(id => [id,
                emptyAt(id) ? '10' : String(20 + (next() % 3) * 10)]));
            const opts = {
                dispenserIds: ids,
                rawCandidates: ids.map((id, offset) => ({
                    id,
                    getAmount: offset % 17 === 0 ? '999' : '1',
                    matches: offset % 29 !== 0,
                })),
                counterStart: 10000 + i * 20,
                dispenserForId: id => Object.assign({
                    GIVE_REMAINING: remainingById.get(id),
                }, oracle ? {
                    FIAT: 'USD', FIAT_AMOUNT: null, GET_AMOUNT: null,
                    ORACLE_ADDRESS: 'oracleAddress',
                } : {}),
                oracleMatch: oracle ? { units: 1, rawUnits: '1' } : null,
                closeFails: i % 97 === 0 ? ids[next() % count] : null,
            };
            const paymentCount = i % 7 === 0 ? 2 : 1;
            if(paymentCount === 2) coverage.twoPayments++;
            const paymentSpecs = Array.from({ length: paymentCount }, (_, payment) => {
                const kind = (i + payment) % 4;
                const amount = i % 11 === 0 ? '0.00000000' : String(1 + (next() % (count + 2))) + '.00000000';
                if(amount === '0.00000000') coverage.wrongPayment++;
                if(kind === 1) coverage.send++;
                if(kind === 2) coverage.batch++;
                if(kind === 3) coverage.contract++;
                const actionIndex = 9000 + i * 2 + payment;
                const source = 'buyerAddress' + (kind === 1 ? String(next() % 4) : '');
                return () => {
                    let extra = {
                        ACTION: kind === 1 ? 'SEND' : kind === 2 ? 'BATCH' : 'DISPENSE',
                        ACTION_INDEX: actionIndex,
                        BLOCK_INDEX: 100 + Math.floor(i / 100),
                        TX_INDEX: i * 2 + payment,
                        SOURCE: source,
                        COIN_AMOUNT: amount,
                        DISPENSE_TYPE: kind === 1 ? 'SEND' : undefined,
                    };
                    if(kind === 2) extra.BATCH_VALUE_LEDGER = seedLedger();
                    if(kind === 3){
                        extra.IS_EMISSION = true;
                        extra.EMISSION_LIMIT_LEDGER = { count: 1, workUnits: contractWork.EMISSION_UNITS };
                        extra.CONTRACT_CALL_WORK_LEDGER = {
                            units: contractWork.ROOT_RUN_UNITS + contractWork.EMISSION_UNITS,
                        };
                    }
                    return dispenseData(extra);
                };
            });
            for(const gatesEnabled of [false, true]){
                const current = makeVenue(Object.assign({}, opts, { bulkWrites: true, gatesEnabled }));
                const staged = makeVenue(Object.assign({}, opts, { bulk: false, gatesEnabled }));
                const actual = await runPayments(current, paymentSpecs);
                const expected = await runPayments(staged, paymentSpecs);
                assert.deepStrictEqual(actual, expected, 'case ' + i + ' gates ' + gatesEnabled);
                coverage.closeFailure += expected.errors.filter(error => error === 'synthetic close failed').length;
            }
        }
        for(let [name, count] of Object.entries(coverage))
            assert.ok(count > 0, name + ' was not exercised');
    });

    it('keeps invalid rows after the payment is used up', async function(){
        const ids = Array.from({ length: 1000 }, (_, i) => 500 + i);
        const { dispense, calls } = makeVenue({ dispenserIds: ids, bulkWrites: true });
        await dispense.parse(null, dispenseData({ BLOCK_INDEX: 1, COIN_AMOUNT: '1.00000000' }), false);
        assert.strictEqual(calls.created.length, 1000);
        assert.strictEqual(statuses(calls)[0], 'valid');
        assert.ok(statuses(calls).slice(1).every(status => status === 'invalid: GET_AMOUNT (insufficient funds)'));
    });

    it('pays all 30 affordable one-unit dispensers in recorded order', async function(){
        const ids = Array.from({ length: 30 }, (_, i) => 500 + i);
        const { dispense, calls } = makeVenue({ dispenserIds: ids });
        await dispense.parse(null, dispenseData({ BLOCK_INDEX: 1, COIN_AMOUNT: '30.00000000' }), false);
        assert.strictEqual(calls.created.length, 30);
        assert.deepStrictEqual(calls.created.map(row => row.DISPENSER_ACTION_INDEX), ids);
    });

    it('reads 5,000 empty dispensers only in bounded pages', async function(){
        const ids = Array.from({ length: 5000 }, (_, i) => 500 + i);
        const { dispense, calls } = makeVenue({
            dispenserIds: ids,
            dispenser: { GIVE_REMAINING: '0' },
            bulkWrites: true,
        });
        await dispense.parse(null, dispenseData({ BLOCK_INDEX: 1, COIN_AMOUNT: '5000' }), false);
        assert.strictEqual(calls.created.length, 5000);
        assert.strictEqual(calls.matchReads, 1);
        assert.strictEqual(calls.pageWidths.length, 50);
        assert.ok(calls.pageWidths.every(width => width === 100));
        assert.strictEqual(calls.detailReads, 0);
        assert.strictEqual(calls.bulkWrites, 0);
        assert.strictEqual(calls.mappingBatches, 0);
        assert.strictEqual(calls.balanceWrites, 5000);
    });

    it('preserves staged invalid rows without an activation height', async function(){
        const { dispense, calls } = makeVenue({ dispenserIds: [500, 501, 502] });
        await dispense.parse(null, dispenseData({ COIN_AMOUNT: '1.00000000' }), false);
        assert.deepStrictEqual(statuses(calls),
            ['valid', 'invalid: GET_AMOUNT (insufficient funds)', 'invalid: GET_AMOUNT (insufficient funds)']);
    });

    it('charges a contract for every raw candidate before details or result writes', async function(){
        const data = dispenseData({
            COIN_AMOUNT: '3.00000000',
            IS_EMISSION: true,
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: contractWork.EMISSION_UNITS },
            CONTRACT_CALL_WORK_LEDGER: {
                units: contractWork.ROOT_RUN_UNITS + contractWork.EMISSION_UNITS,
            },
        });
        const expected = data.CONTRACT_CALL_WORK_LEDGER.units + 3 * contractWork.DISPENSER_SERVICE_UNITS;
        const venue = makeVenue({
            dispenserIds: [500, 501, 502],
            dispenserForId: id => ({ GIVE_REMAINING: id === 501 ? '0' : '10' }),
            bulkWrites: true,
            onWrite: () => assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units, expected),
        });
        await venue.dispense.parse(null, data, false);
        assert.deepStrictEqual(statuses(venue.calls),
            ['valid', 'invalid: insufficient funds ', 'valid']);
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units, expected);
    });

    it('shares one contract call meter across a dispenser SEND, ORDER and SWAP', async function(){
        const handler = { config: { NETWORK: 'regtest', COIN: 'BTC' } };
        const callLedger = { units: contractWork.ROOT_RUN_UNITS };
        const emissionLedger = { count: 0, workUnits: 0 };
        const emitted = action => dispenseData({
            ACTION: action,
            DISPENSE_TYPE: action === 'SEND' ? 'SEND' : undefined,
            COIN_AMOUNT: '2.00000000',
            IS_EMISSION: true,
            CONTRACT_CALL_WORK_LEDGER: callLedger,
            EMISSION_LIMIT_LEDGER: emissionLedger,
        });

        const send = emitted('SEND');
        contractWork.reserveEmission(handler, send);
        const venue = makeVenue({ dispenserIds: [500, 501] });
        await venue.dispense.parse(null, send, false);

        const order = emitted('ORDER');
        contractWork.reserveEmission(handler, order);
        contractWork.chargeOrderReads(handler, order, 3, 1);
        contractWork.chargeOrderMatch(handler, order, 1);

        const swap = emitted('SWAP');
        contractWork.reserveEmission(handler, swap);
        contractWork.chargeOrderReads(handler, swap, 2, 0);
        contractWork.chargeOrderMatch(handler, swap, 1);

        const marketReads = 6 * contractWork.ORDER_READ_UNITS;
        const expected = contractWork.ROOT_RUN_UNITS +
            3 * contractWork.EMISSION_UNITS +
            2 * contractWork.DISPENSER_SERVICE_UNITS +
            marketReads + 2 * contractWork.ORDER_MATCH_UNITS;
        assert.strictEqual(callLedger.units, expected);
        assert.strictEqual(emissionLedger.count, 3);
        assert.strictEqual(emissionLedger.workUnits, expected - contractWork.ROOT_RUN_UNITS);
        assert.deepStrictEqual(venue.calls.created.map(row => row.DISPENSER_ACTION_INDEX),
            [500, 501]);
    });

    it('finds an affordable dispenser after 99, 100, 101 or 200 unaffordable rows', async function(){
        for(const count of [99, 100, 101, 200]){
            for(const position of ['first', 'middle', 'last']){
                let affordableAt = position === 'first' ? 0 :
                    position === 'middle' ? Math.floor(count / 2) : count;
                let rows = Array.from({ length: count + 1 }, (_, offset) => ({
                    id: 500 + offset,
                    getAmount: offset === affordableAt ? '1' : '2',
                }));
                const venue = makeVenue({
                    rawCandidates: rows,
                    dispenserForId: id => ({ GET_AMOUNT: id === 500 + affordableAt ? '1' : '2' }),
                });
                await venue.dispense.parse(null, dispenseData({ COIN_AMOUNT: '1' }), false);
                assert.deepStrictEqual(venue.calls.created.map(row => row.DISPENSER_ACTION_INDEX),
                    [500 + affordableAt], count + ' rows, affordable ' + position);
                assert.strictEqual(venue.calls.matchReads, 1);
            }
        }
    });

    it('keeps SQL-excluded rows out and prices a bad oracle between affordable rows', async function(){
        const rows = Array.from({ length: 100 }, (_, i) => ({ id: 500 + i, getAmount: '3' }));
        rows.push(
            { id: 600, getAmount: '1' },
            { id: 601, getAmount: '1', matches: false },
            { id: 602, getAmount: '1', matches: false },
            { id: 603, fiat: true },
            { id: 604, getAmount: '1' });
        const venue = makeVenue({
            rawCandidates: rows,
            dispenserForId: id => id === 603
                ? { FIAT: 'USD', FIAT_AMOUNT: '1', GET_AMOUNT: null }
                : { GET_AMOUNT: '1' },
        });
        await venue.dispense.parse(null, dispenseData({ COIN_AMOUNT: '2' }), false);
        assert.deepStrictEqual(venue.calls.created.map(row => row.DISPENSER_ACTION_INDEX),
            [600, 603, 604]);
        assert.deepStrictEqual(statuses(venue.calls),
            ['valid', 'invalid: no matching price snapshot', 'valid']);
        assert.strictEqual(venue.calls.matchReads, 1);
    });

    it('charges 100 raw candidates even when none survives affordability filtering', async function(){
        const initial = contractWork.ROOT_RUN_UNITS + contractWork.EMISSION_UNITS;
        const data = dispenseData({
            COIN_AMOUNT: '1', IS_EMISSION: true,
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: contractWork.EMISSION_UNITS },
            CONTRACT_CALL_WORK_LEDGER: { units: initial },
        });
        const rows = Array.from({ length: 100 }, (_, i) => ({ id: 500 + i, getAmount: '2' }));
        const venue = makeVenue({ rawCandidates: rows });
        await venue.dispense.parse(null, data, false);
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units,
            initial + 100 * contractWork.DISPENSER_SERVICE_UNITS);
        assert.strictEqual(venue.calls.pageWidths.length, 0);
        assert.strictEqual(venue.calls.created.length, 0);
    });

    it('bounds 2,000 contract candidates at affordable work plus one and writes nothing', async function(){
        const initial = contractWork.ROOT_RUN_UNITS + contractWork.EMISSION_UNITS;
        const data = dispenseData({
            COIN_AMOUNT: '2000', IS_EMISSION: true,
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: contractWork.EMISSION_UNITS },
            CONTRACT_CALL_WORK_LEDGER: { units: initial },
        });
        const rows = Array.from({ length: 2000 }, (_, i) => ({ id: 500 + i, getAmount: '1' }));
        const venue = makeVenue({ rawCandidates: rows });
        const affordable = Math.floor((contractWork.MAX_CALL_WORK_UNITS - initial) /
            contractWork.DISPENSER_SERVICE_UNITS);
        await assert.rejects(() => venue.dispense.parse(null, data, false),
            /contract work: call limit exceeded/);
        assert.deepStrictEqual(venue.calls.matchRawWidths, [affordable + 1]);
        assert.strictEqual(venue.calls.pageWidths.length, 0);
        assert.strictEqual(venue.calls.created.length, 0);
    });

    it('allows a contract candidate that consumes its last complete service unit', async function(){
        const data = dispenseData({
            COIN_AMOUNT: '0', IS_EMISSION: true,
            EMISSION_LIMIT_LEDGER: { count: 1, workUnits: contractWork.EMISSION_UNITS },
            CONTRACT_CALL_WORK_LEDGER: {
                units: contractWork.MAX_CALL_WORK_UNITS - contractWork.DISPENSER_SERVICE_UNITS,
            },
        });
        const venue = makeVenue({ rawCandidates: [{ id: 500, getAmount: '1' }] });
        await venue.dispense.parse(null, data, false);
        assert.strictEqual(data.CONTRACT_CALL_WORK_LEDGER.units, contractWork.MAX_CALL_WORK_UNITS);
        assert.strictEqual(venue.calls.created.length, 0);
    });
});
