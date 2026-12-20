// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.
//
// A SEND handler on a batched-statement database for the touched-key cap suites: it records
// every statement, the sends rows the batched path writes and the legs the per-leg path writes.

'use strict';

const crypto = require('crypto');
const sinon = require('sinon');

const { createMockIndexer, createBaseData, createTokenInfo } = require('../../../../fixtures/mocks.js');
const Send = require('../../../../../src/actions/send/index.js');

const SOURCE = 'mr9be3iRkfcWj9onyGFzyDSpfRwga2WtxH';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58(buffer){
    let value = BigInt('0x' + buffer.toString('hex'));
    let encoded = '';
    while(value > 0n){
        encoded = ALPHABET[Number(value % 58n)] + encoded;
        value /= 58n;
    }
    return encoded;
}

// A distinct, checksummed regtest P2PKH address per index.
function destination(index){
    let payload = Buffer.alloc(21);
    payload[0] = 0x6f;
    payload.writeUInt32BE(index + 1, 17);
    let first = crypto.createHash('sha256').update(payload).digest();
    let checksum = crypto.createHash('sha256').update(first).digest().subarray(0, 4);
    return base58(Buffer.concat([payload, checksum]));
}

// FORMAT 1 wire params: one TICK, then AMOUNT and DESTINATION per leg, then an empty MEMO.
function briefParams(destinations){
    let params = ['1', 'TEST'];
    for(const address of destinations) params.push('1', address);
    params.push('');
    return params;
}

function actionsFor(indexer){
    return {
        config: indexer.config,
        util: indexer.util,
        mapper: indexer.mapper,
        decoderDb: indexer.decoderDb,
        indexerDb: indexer.indexerDb,
        protocolChanges: { isDefined: sinon.stub().returns(true), isEnabled: sinon.stub().resolves(true) },
        actionExecute: { runControllerGuard: sinon.stub().resolves({ allow: true, gasBilled: 0 }) },
        processAction: sinon.stub().resolves()
    };
}

function sendsRows(args){
    let rows = [];
    for(let i = 0; i < args.length; i += 7)
        rows.push({ destinationId: args[i + 1], statusId: args[i + 4], ordinal: args[i + 6] });
    return rows;
}

// Serve the batched SEND statements from an in-memory address table.
function serveStatements(world, sql, args){
    if(sql.startsWith('SELECT action_index FROM sends WHERE action_index=?'))
        return world.reparse ? [{ action_index: args[0] }] : [];
    if(sql.startsWith('SELECT id, address FROM index_addresses WHERE address IN'))
        return args.filter((address) => world.ids.has(address)).map((address) => ({ id: world.ids.get(address), address }));
    if(sql.startsWith('SELECT id FROM index_addresses ORDER BY id DESC'))
        return [{ id: world.ids.size }];
    if(sql.startsWith('INSERT IGNORE INTO index_addresses')){
        for(let i = 0; i < args.length; i += 3) world.ids.set(args[i + 1], args[i]);
        world.minted.push(...args.filter((_, i) => i % 3 === 1));
    }
    if(sql.startsWith('INSERT INTO sends')) world.sends.push(...sendsRows(args));
    return [];
}

// Parse one SEND to `destinations` on `network` at `height`: FORMAT 1 unless raw params are given.
// `reparse` answers that the action's sends rows already exist; `emission` marks it VM-emitted.
async function runCappedSend(destinations, { network = 'regtest', height = 100, params = null, format = 1, reparse = false, emission = false } = {}){
    let indexer = createMockIndexer();
    indexer.config.NETWORK = network;
    indexer.config.COIN = 'BTC';
    let db = indexer.indexerDb;
    db.config = indexer.config;
    Object.assign(db, { _sendBulkStatements: true, transactionConnection: {}, blockIndex: height,
        suppressIndexIdCreation: false, probeRecoveryPending: sinon.stub().resolves(false) });
    let world = { ids: new Map([[SOURCE, 1]]), minted: [], sends: [], perLeg: [], unregistered: [], statuses: new Map(), reparse };
    db.doQuery.callsFake(async (sql, args = []) => serveStatements(world, String(sql), args));
    db.createSend.callsFake(async (row) => { world.perLeg.push({ DESTINATION: row.DESTINATION, STATUS: row.STATUS }); });
    db.createUnregisteredSend = sinon.stub().callsFake(async (row, ordinal) => {
        world.unregistered.push({ DESTINATION: row.DESTINATION, STATUS: row.STATUS, ordinal });
    });
    let token = createTokenInfo({ TICK: 'TEST', TICK_ID: 1, DECIMALS: 0 });
    db.getTokenInfo.callsFake(async (tick) => String(tick) === 'TEST' ? token
        : createTokenInfo({ TICK: tick, TICK_ID: 2, DECIMALS: 8 }));
    db.getAddressBalances.resolves({ 1: String(destinations.length + 10), 2: '1000' });
    db.isActionAllowed.resolves(true);
    db.createStatus.callsFake(async (status) => {
        if(!world.statuses.has(status)) world.statuses.set(status, world.statuses.size + 1);
        return world.statuses.get(status);
    });
    let data = createBaseData({ ACTION: 'SEND', FORMAT: format, SOURCE, BLOCK_INDEX: height, ACTION_INDEX: 7000 });
    if(emission) data.IS_EMISSION = true;
    await new Send(actionsFor(indexer)).parse(params || briefParams(destinations), data, null);
    let statusOf = new Map([...world.statuses].map(([status, id]) => [id, status]));
    return {
        status: data.STATUS,
        db,
        minted: world.minted,
        rows: world.sends.map((row) => ({ ...row, status: statusOf.get(row.statusId) })),
        perLegSends: world.perLeg,
        unregisteredSends: world.unregistered,
        statements: db.doQuery.getCalls().map((call) => String(call.args[0]))
    };
}

module.exports = { SOURCE, destination, briefParams, runCappedSend };
