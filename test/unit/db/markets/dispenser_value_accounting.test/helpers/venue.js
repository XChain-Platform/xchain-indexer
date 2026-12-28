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
 **********************************************************************
 * test/unit/db/markets/dispenser_value_accounting.test/helpers/venue.js
 *
 * The DISPENSE venue every dispenser_value_accounting suite runs the real
 * handler in: a stub indexer db, the BATCH_ISSUANCE_LIMITS gate, and readers for
 * the rows the handler wrote.
 ********************************************************************/

'use strict';

process.env.INDEXER_COIN    = process.env.INDEXER_COIN    || 'BTC';
process.env.INDEXER_NETWORK = process.env.INDEXER_NETWORK || 'regtest';

const Utility  = require('../../../../../../src/utility.js');
const Dispense = require('../../../../../../src/actions/dispense/index.js');

const DISPENSER_ADDRESS = 'dispenserAddress11111111111';
const BUYER             = 'buyerAddress';

// What batch.js seeds, verbatim, once BATCH_ISSUANCE_LIMITS is enabled.
function seedLedger(){
    return { nativeFeeConsumed: '0', coinAmountConsumed: '0', oracleFeeConsumed: {} };
}

function makeUtil(){
    let util = new Utility();
    util.config['COIN']              = 'BTC';
    util.config['NETWORK']           = 'regtest';
    util.config['FEE_TOLERANCE_MIN'] = '0.95';
    return util;
}

// A dispenser giving 10 tokens per fill at 1 coin a fill, with escrow for exactly
// ONE fill. The one-fill cap is what makes attribution observable: each settlement
// draws exactly the fill price, never the whole payment.
function dispenserRow(extra){
    return Object.assign({
        ACTION_INDEX:   500,
        SOURCE:         'dispenserOwner',
        GET_ADDRESS:    DISPENSER_ADDRESS,
        GET_COIN:       'BTC',
        GET_TICK:       'BTC',
        GET_AMOUNT:     '1.00000000',
        GIVE_COIN:      'BTC',
        GIVE_TICK:      'TOKEN',
        GIVE_AMOUNT:    '10',
        GIVE_REMAINING: '10',
        GIVE_OWNERSHIP: 0,
        FIAT:           null,
        FIAT_AMOUNT:    null,
        ORACLE_ADDRESS: null,
        ALLOW_LIST:     null,
        BLOCK_LIST:     null
    }, extra || {});
}

/**
 * A DISPENSE venue.
 *
 * opts.dispenserIds : the action_indexes findMatchingDispensers returns. More than
 *                     one is the several-dispensers-behind-one-address shape (row 19).
 * opts.limits       : false pins BATCH_ISSUANCE_LIMITS OFF (the replay case).
 * opts.dispenser    : dispenser-row overrides applied to every id.
 */
function makeVenue(opts){
    opts = opts || {};
    let util  = makeUtil();
    let calls = { created: [], gateQueries: [], matchReads: 0, matchRawWidths: [],
        pageWidths: [], detailReads: 0,
        bulkWrites: 0, mappingBatches: 0, balanceWrites: 0, closes: [],
        events: [], tables: {
            actions: [], dispenses: [], credits: [], debits: [], escrows: [],
            balances: [], mappings: [], dispenserStatuses: []
        } };
    const clone = value => JSON.parse(JSON.stringify(value));
    const recordAction = (actionIndex, data) => {
        let row = {
            ACTION_INDEX: actionIndex,
            ACTION: data['ACTION'],
            BLOCK_INDEX: data['BLOCK_INDEX'],
            TX_INDEX: data['TX_INDEX'],
            SOURCE: data['SOURCE'] || null,
        };
        calls.tables.actions.push(row);
        calls.events.push(['action', clone(row)]);
        return actionIndex;
    };
    const recordMappings = (dispense, dispenser) => {
        let rows = [
            ['tick', dispense['GIVE_TICK']],
            ['tick', dispense['GET_TICK']],
            ['address', dispense['DESTINATION']],
            ['address', dispenser['GET_ADDRESS']],
        ].map(([type, value]) => ({ ACTION_INDEX: dispense['ACTION_INDEX'], TYPE: type, VALUE: value }));
        calls.tables.mappings.push(...rows);
        calls.events.push(['mappings', clone(rows)]);
    };
    util.processTransactionLedgerChanges = async (db, dispense, credits, debits, escrows) => {
        for(let [name, rows] of [['credits', credits], ['debits', debits], ['escrows', escrows]]){
            let complete = rows.map(row => ({ ACTION_INDEX: dispense['ACTION_INDEX'], ROW: clone(row) }));
            calls.tables[name].push(...complete);
            if(complete.length) calls.events.push([name, clone(complete)]);
        }
    };
    if(opts.oracleMatch) util.reverseOraclePriceMatch = async () => clone(opts.oracleMatch);
    let ids = opts.dispenserIds || [500];
    let simulateMatching = Array.isArray(opts.rawCandidates);
    let rawCandidates = opts.rawCandidates || ids.map(id => {
        let details = Object.assign({}, opts.dispenser || {},
            opts.dispenserForId ? opts.dispenserForId(id) : {});
        return {
            id,
            getAmount: details.GET_AMOUNT === undefined ? '1' : details.GET_AMOUNT,
            fiat: details.FIAT !== undefined && details.FIAT !== null,
        };
    });
    let nextActionIndex = opts.counterStart || 42;
    let indexerDb = {
        findMatchingDispensers:      async (data, options) => {
            calls.matchReads++;
            let rows = rawCandidates.filter(row => row.matches !== false);
            if(options && Object.prototype.hasOwnProperty.call(options, 'afterActionIndex')){
                let start = rows.findIndex(row => row.id > options.afterActionIndex);
                rows = start < 0 ? [] : rows.slice(start, start + options.limit);
            } else if(options && Number.isSafeInteger(options.rawLimit)){
                rows = rows.slice(0, options.rawLimit);
            }
            calls.matchRawWidths.push(rows.length);
            let matches = (simulateMatching ? rows.filter(row => row.fiat === true ||
                util.bcgte(data['COIN_AMOUNT'], row.getAmount || '1')) : rows).map(row => row.id);
            Object.defineProperty(matches, 'rawCandidateCount', { value: rows.length });
            return matches;
        },
        // A FRESH row per id, so nothing but the value accounting can stop a later
        // dispenser in the loop (the persisted escrow decrement is out of scope here).
        getDispenserInfo:            async (coin, action_index) => {
                                        calls.detailReads++;
                                        return dispenserRow(Object.assign({ ACTION_INDEX: action_index },
                                            opts.dispenserForId ? opts.dispenserForId(action_index) : (opts.dispenser || {})));
                                    },
        getClosedDispenserAtAddress: async () => null,
        deleteActionIndex:           async () => {},
        createActionIndex:           async data => recordAction(nextActionIndex++, data),
        getTokenInfo:                async () => null,
        getList:                     async () => [],
        createDispense:              async (d) => {
                                        if(typeof opts.onWrite === 'function') opts.onWrite(d);
                                        let row = clone(d);
                                        calls.created.push(row);
                                        calls.tables.dispenses.push(row);
                                        calls.events.push(['dispense', clone(row)]);
                                    },
        updateBalances:              async addresses => {
                                        let rows = (addresses || []).map(address => ({ ADDRESS: address }));
                                        calls.balanceWrites++;
                                        calls.tables.balances.push(...rows);
                                        calls.events.push(['balances', clone(rows)]);
                                    },
        getDispenserDispenseCount:   async () => 0,
        getOraclePricesInTimeRange:  async () => opts.oraclePrices || [],
        getPricesInTimeRange:        async () => opts.snapshots    || []
    };
    if(opts.bulk !== false){
        indexerDb.getDispenserInfoPage = async (coin, pageIds) => {
            calls.pageWidths.push(pageIds.length);
            return new Map(pageIds.map(actionIndex => [actionIndex,
                dispenserRow(Object.assign({ ACTION_INDEX: actionIndex },
                    opts.dispenserForId ? opts.dispenserForId(actionIndex) : (opts.dispenser || {})))]));
        };
    }
    if(opts.bulkWrites === true){
        indexerDb.createActionIndexes = async (data, count) =>
            Array.from({ length: count }, () => recordAction(nextActionIndex++, data));
        indexerDb.createDispenses = async rows => {
            if(typeof opts.onBulkWrite === 'function') opts.onBulkWrite(rows);
            calls.bulkWrites++;
            for(let source of rows){
                let row = clone(source);
                calls.created.push(row);
                calls.tables.dispenses.push(row);
            }
            calls.events.push(['dispenses', clone(rows)]);
        };
        indexerDb.createDispenseMappings = async (rows, dispenserInfo) => {
            calls.mappingBatches++;
            for(let row of rows) recordMappings(row, dispenserInfo[row['DISPENSER_ACTION_INDEX']]);
        };
    }
    let actions = {
        config:          util.config,
        decoderDb:       {},
        indexerDb:       indexerDb,
        util:            util,
        mapper:          { createMappings: async dispense => {
            let dispenser = dispenserRow(Object.assign({ ACTION_INDEX: dispense['DISPENSER_ACTION_INDEX'] },
                opts.dispenserForId ? opts.dispenserForId(dispense['DISPENSER_ACTION_INDEX']) : (opts.dispenser || {})));
            recordMappings(dispense, dispenser);
        } },
        protocolChanges: {
            isEnabled: async (name) => {
                calls.gateQueries.push(name);
                if(typeof opts.gatesEnabled === 'boolean') return opts.gatesEnabled;
                if(name === 'BATCH_ISSUANCE_LIMITS')
                    return opts.limits !== false;
                return true;
            }
        },
        processAction: async (action, params, data) => {
            let actionIndex = recordAction(nextActionIndex++, data);
            let close = Object.assign({ ACTION_INDEX: actionIndex }, clone(data));
            calls.closes.push(close);
            calls.tables.dispenserStatuses.push({
                ACTION_INDEX: actionIndex,
                DISPENSER_ACTION_INDEX: data['DISPENSER_ACTION_INDEX'],
                STATUS: data['DISPENSER_STATUS'],
            });
            calls.events.push(['dispenserStatus', clone(calls.tables.dispenserStatuses.at(-1))]);
            if(opts.closeFails === data['DISPENSER_ACTION_INDEX']) throw new Error('synthetic close failed');
        }
    };
    return { dispense: new Dispense(actions), calls: calls, util: util, actions: actions };
}

function dispenseData(extra){
    return Object.assign({
        ACTION_INDEX:     1,
        BLOCK_INDEX:      100,
        BLOCK_TIME:       1000,
        TX_INDEX:         7,
        COIN:             'BTC',
        SOURCE:           BUYER,
        COIN_AMOUNT:      '3.00000000',
        COIN_DESTINATION: DISPENSER_ADDRESS
    }, extra || {});
}

function statuses(calls){
    return calls.created.map(d => d['STATUS']);
}

function getAmounts(calls){
    return calls.created.map(d => String(d['GET_AMOUNT']));
}

module.exports = {
    DISPENSER_ADDRESS, BUYER, seedLedger, makeUtil, dispenserRow, makeVenue,
    dispenseData, statuses, getAmounts
};
