#!/usr/bin/env node
'use strict';

/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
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
 *
 * Stats read-model status and restart operator.
 *
 * Backfills run only in the indexer's block loop. This command never
 * performs a backfill, so it cannot race a block write. A restart clears
 * the selected family state and takes effect when the next block runs.
 * Point INDEXER_DB_* at a replica to inspect or restart the replica.
 *
 * Usage:
 *   node bin/stats-backfill.js --status
 *   node bin/stats-backfill.js --restart <family|all>
 *
 *********************************************************************/

if(require.main === module) require('dotenv').config({ quiet: true });

const USAGE = [
    'Usage:',
    '  node bin/stats-backfill.js --status',
    '  node bin/stats-backfill.js --restart <family|all>',
    '',
    'Backfills run only in the indexer block loop. This command never runs one.',
    'A restart takes effect when the next block runs.'
].join('\n');

function printStatus(readiness, write){
    const names = Object.keys(readiness || {}).sort();
    for(const name of names){
        const state = readiness[name];
        write(name + ' ready=' + (state.ready ? 'yes' : 'no') +
            ' cursor=' + String(state.cursor) + ' mode=' + String(state.mode));
    }
    write('Next: node bin/stats-backfill.js --status');
}

function parseArguments(argv){
    if(argv.length === 1 && argv[0] === '--status') return { verb: 'status' };
    if(argv.length === 2 && argv[0] === '--restart' && argv[1])
        return { verb: 'restart', family: argv[1] };
    return null;
}

async function runStatsBackfill(argv, db, io){
    io = io || {};
    const write = io.write || (line => console.log(line));
    const error = io.error || (line => console.error(line));
    const args = parseArguments(argv);
    if(!args){
        error(USAGE);
        return 1;
    }

    const readiness = await db.statsReadiness();
    if(args.verb === 'status'){
        printStatus(readiness, write);
        return 0;
    }

    const names = Object.keys(readiness || {}).sort();
    if(args.family !== 'all' && !Object.prototype.hasOwnProperty.call(readiness, args.family)){
        error('Unknown stats family: ' + args.family);
        error('Families: ' + names.concat('all').join(', '));
        return 1;
    }

    if(args.family === 'all') await db.restartStatsAll();
    else await db.restartStatsFamily(args.family);
    printStatus(await db.statsReadiness(), write);
    return 0;
}

async function openDatabase(){
    const config = require('../src/config.js');
    const Database = require('../src/db');
    const Utility = require('../src/utility.js');
    const host = process.env.INDEXER_DB_HOST;
    const port = process.env.INDEXER_DB_PORT;
    const name = process.env.INDEXER_DB_NAME;
    const user = process.env.INDEXER_DB_USER;
    const pass = process.env.INDEXER_DB_PASS;
    if(!host || !name || !user)
        throw new Error('INDEXER_DB_HOST, INDEXER_DB_NAME, and INDEXER_DB_USER must be set');
    const cfg = config.getConfig();
    return new Database(host, port, name, user, pass, { config: cfg, util: new Utility(cfg) });
}

async function main(){
    let db;
    try {
        const argv = process.argv.slice(2);
        if(!parseArguments(argv)){
            console.error(USAGE);
            return 1;
        }
        db = await openDatabase();
        return await runStatsBackfill(argv, db);
    } finally {
        if(db && db.pool) await db.pool.end();
    }
}

module.exports = { USAGE, parseArguments, printStatus, runStatsBackfill };

if(require.main === module){
    main().then(code => {
        process.exitCode = code;
    }).catch(err => {
        console.error('stats-backfill: ' + ((err && err.message) || err));
        process.exitCode = 1;
    });
}
