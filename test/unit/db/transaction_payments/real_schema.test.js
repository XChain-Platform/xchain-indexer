// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

'use strict';

const assert = require('assert');

const deposits = require('../../../../src/db/deposits/index.js');
const { makeMigrationDb } = require('../../../helpers/sqlMigrationDb.js');

const CONTRACT = 700;
const OTHER_CONTRACT = 701;
const CALLER = 800;
const CONTRACT_CALLER = 801;
const ACTION_IDS = {
    EXECUTE: 1,
    DEPOSIT: 2,
    SEND: 3,
};

function action(book, actionIndex, txIndex, sourceId, actionId){
    book.insert('actions', {
        action_index: actionIndex,
        block_index: 1,
        tx_index: txIndex,
        action_id: actionId,
        source_id: sourceId,
    });
}

function deposit(book, ids, amount, statusId, contractIndex = CONTRACT){
    action(book, ids.action, ids.tx, ids.source, ACTION_IDS.DEPOSIT);
    book.insert('deposits', {
        action_index: ids.action,
        contract_index: contractIndex,
        source_id: ids.source,
        tick_id: 1,
        amount,
        status_id: statusId,
        block_index: 1,
    });
}

function executionAction(book, ids){
    action(book, ids.action, ids.tx, ids.source, ACTION_IDS.EXECUTE);
}

function sendAction(book, ids){
    action(book, ids.action, ids.tx, ids.source, ACTION_IDS.SEND);
}

function settleExecution(book, ids, contractIndex = CONTRACT, methodName = 'execute'){
    book.insert('contract_executions', {
        action_index: ids.action,
        contract_index: contractIndex,
        caller_id: ids.source,
        method_name: methodName,
        gas_used: 1,
        gas_limit: 1,
        status_id: 1,
        emitted_count: 0,
        block_index: 1,
    });
}

function paymentRows(book, executionActionIndex, contractIndex = CONTRACT){
    const db = { doQuery: async (sql, args) => book.rows(sql, args) };
    return deposits.getTransactionPaymentsForVM.call(db, contractIndex, executionActionIndex);
}

function amounts(rows){
    return rows.map(row => row.amount);
}

function registerBasicCases(getFixture){
    it('A credits a deposit before an execution in the same batch transaction', async function () {
        const { book, valid } = getFixture();
        deposit(book, { action: 10, tx: 1, source: CALLER }, '10', valid);
        executionAction(book, { action: 11, tx: 1, source: CALLER });
        assert.deepStrictEqual(amounts(await paymentRows(book, 11)), ['10']);
    });

    it('B excludes a deposit in an earlier transaction', async function () {
        const { book, valid } = getFixture();
        deposit(book, { action: 20, tx: 2, source: CALLER }, '20', valid);
        executionAction(book, { action: 21, tx: 3, source: CALLER });
        assert.deepStrictEqual(await paymentRows(book, 21), []);
    });

    it('C excludes a deposit to another contract', async function () {
        const { book, valid } = getFixture();
        deposit(book, { action: 30, tx: 4, source: CALLER }, '30', valid, OTHER_CONTRACT);
        executionAction(book, { action: 31, tx: 4, source: CALLER });
        assert.deepStrictEqual(await paymentRows(book, 31), []);
    });

    it('D excludes an invalid deposit', async function () {
        const { book, invalid } = getFixture();
        deposit(book, { action: 40, tx: 5, source: CALLER }, '40', invalid);
        executionAction(book, { action: 41, tx: 5, source: CALLER });
        assert.deepStrictEqual(await paymentRows(book, 41), []);
    });

    it('E excludes a deposit after the execution', async function () {
        const { book, valid } = getFixture();
        executionAction(book, { action: 50, tx: 6, source: CALLER });
        deposit(book, { action: 51, tx: 6, source: CALLER }, '50', valid);
        assert.deepStrictEqual(await paymentRows(book, 50), []);
    });
}

function registerExecutionWindowCases(getFixture){
    it('F credits only deposits settled after the previous same-contract execution', async function () {
        const { book, valid } = getFixture();
        deposit(book, { action: 60, tx: 7, source: CALLER }, '60', valid);
        const first = { action: 61, tx: 7, source: CALLER };
        executionAction(book, first);
        assert.deepStrictEqual(amounts(await paymentRows(book, 61)), ['60']);

        settleExecution(book, first);
        deposit(book, { action: 62, tx: 7, source: CALLER }, '62', valid);
        executionAction(book, { action: 63, tx: 7, source: CALLER });
        assert.deepStrictEqual(amounts(await paymentRows(book, 63)), ['62']);
    });

    it('G gives a nested contract execution an empty payment map', async function () {
        const { book, valid } = getFixture();
        deposit(book, { action: 70, tx: 8, source: CALLER }, '70', valid);
        executionAction(book, { action: 71, tx: 8, source: CONTRACT_CALLER });
        assert.deepStrictEqual(await paymentRows(book, 71), []);
    });
}

function registerGuardRowCases(getFixture){
    it('H credits a deposit guarded by the target contract', async function () {
        const { book, valid } = getFixture();
        const guardedDeposit = { action: 80, tx: 9, source: CALLER };
        deposit(book, guardedDeposit, '110', valid);
        settleExecution(book, guardedDeposit, CONTRACT, 'guard');
        executionAction(book, { action: 81, tx: 9, source: CALLER });
        assert.deepStrictEqual(amounts(await paymentRows(book, 81)), ['110']);
    });

    it('I credits a deposit before a guarded send by the caller', async function () {
        const { book, valid } = getFixture();
        deposit(book, { action: 90, tx: 10, source: CALLER }, '110', valid);
        const guardedSend = { action: 91, tx: 10, source: CALLER };
        sendAction(book, guardedSend);
        settleExecution(book, guardedSend, CONTRACT, 'guard');
        executionAction(book, { action: 92, tx: 10, source: CALLER });
        assert.deepStrictEqual(amounts(await paymentRows(book, 92)), ['110']);
    });
}

describe('VM transaction payment attribution against the real schema', function () {
    let fixture;

    beforeEach(function () {
        const book = makeMigrationDb([
            'actions.sql',
            'deposits.sql',
            'index_actions.sql',
            'index_statuses.sql',
            'index_tickers.sql',
            'contract_executions.sql',
        ]);
        book.insert('index_actions', { id: ACTION_IDS.EXECUTE, action: 'EXECUTE' });
        book.insert('index_actions', { id: ACTION_IDS.DEPOSIT, action: 'DEPOSIT' });
        book.insert('index_actions', { id: ACTION_IDS.SEND, action: 'SEND' });
        book.insert('index_statuses', { id: 1, status: 'valid' });
        book.insert('index_statuses', { id: 2, status: 'invalid' });
        book.insert('index_tickers', { id: 1, tick: 'PAY', block_index: 1 });
        fixture = { book, valid: 1, invalid: 2 };
    });

    afterEach(function () {
        fixture.book.close();
    });

    const getFixture = () => fixture;
    registerBasicCases(getFixture);
    registerExecutionWindowCases(getFixture);
    registerGuardRowCases(getFixture);
});
