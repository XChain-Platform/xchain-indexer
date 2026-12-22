#!/usr/bin/env node
/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 ********************************************************************/

'use strict';

const mariadb = require('mariadb');
const Database = require('../src/db');
const Utility = require('../src/utility.js');
const { readOwnershipEscrowAudit } = require('../src/consensus/ownership_escrow_plan.js');

function required(name, value){
    if(value === undefined || value === '') throw new Error('missing required environment variable ' + name);
    return value;
}

// Settings are read by literal name so the documentation coverage check can see them.
function indexerDbSettings(){
    return {
        host: process.env.INDEXER_DB_HOST, port: process.env.INDEXER_DB_PORT,
        name: process.env.INDEXER_DB_NAME, user: process.env.INDEXER_DB_USER,
        pass: process.env.INDEXER_DB_PASS
    };
}

// Each HUB_DB_* setting falls back to its INDEXER_DB_* counterpart.
function hubDbSettings(){
    let local = indexerDbSettings();
    return {
        host: process.env.HUB_DB_HOST || local.host, port: process.env.HUB_DB_PORT || local.port,
        name: process.env.HUB_DB_NAME || local.name, user: process.env.HUB_DB_USER || local.user,
        pass: process.env.HUB_DB_PASS || local.pass
    };
}

function poolOptions(settings){
    return {
        host: settings.host, port: Number(settings.port || 3306), database: settings.name,
        user: settings.user, password: settings.pass, connectionLimit: 1
    };
}

function adapter(pool){
    return {
        async doQuery(sql, args){ return await pool.query(sql, args); },
        async doQueryStrict(sql, args){ return await pool.query(sql, args); }
    };
}

// Reads the audit counts at the indexed tip; any connection or query error rejects.
async function runAudit(db, mirrorPool, network, coin){
    // Outside a transaction doQuery turns a query error into an empty result, which this
    // audit would report as zero conflicts. Every read here must fail the run instead.
    db.doQuery = db.doQueryStrict.bind(db);
    // One direct acquire per pool fails within the pool's acquire timeout when a
    // database is unreachable, instead of waiting out the service reconnect loop.
    for(let pool of [db.pool, mirrorPool]){
        let connection = await pool.getConnection();
        await connection.release();
    }
    let tipRows = await db.doQuery(
        'SELECT block_index, block_time FROM blocks ORDER BY block_index DESC LIMIT 1', []);
    if(!tipRows || tipRows.length === 0) throw new Error('indexer database has no indexed block');
    let tip = tipRows[0];
    let result = await readOwnershipEscrowAudit(db, Number(tip.block_index), Number(tip.block_time));
    return Object.assign({ network, coin, block_index: Number(tip.block_index) }, result.counts);
}

function hasConflicts(output){
    return output.ticks_with_several_live_offers !== 0 ||
        output.ticks_with_multiple_pending_commitments !== 0 ||
        output.non_owner_live_offers !== 0 ||
        output.ambiguous_pending_commitments !== 0;
}

async function main(){
    let network = required('INDEXER_NETWORK', process.env.INDEXER_NETWORK);
    let coin = required('INDEXER_COIN', process.env.INDEXER_COIN);
    let localOptions = poolOptions(indexerDbSettings());
    let mirrorPool = mariadb.createPool(poolOptions(hubDbSettings()));
    let indexer = { config: { NETWORK: network, COIN: coin }, util: new Utility(),
        hubDb: adapter(mirrorPool) };
    let db = new Database(localOptions.host, localOptions.port, localOptions.database,
        localOptions.user, localOptions.password, indexer);
    try {
        let output = await runAudit(db, mirrorPool, network, coin);
        process.stdout.write(JSON.stringify(output) + '\n');
        if(hasConflicts(output)) process.exitCode = 2;
    } finally {
        await Promise.all([db.pool.end(), mirrorPool.end()]);
    }
}

if(require.main === module){
    main().catch(error => {
        process.stderr.write('ownership escrow audit failed: ' + error.message + '\n');
        process.exitCode = 1;
    });
}

module.exports = { hasConflicts, main, runAudit };
