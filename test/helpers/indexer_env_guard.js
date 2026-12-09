// Copyright © 2025-2026 Dankest, LLC
// Based on XChain Platform by Dankest, LLC - https://dankest.llc
//
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This file is part of XChain Platform. Licensed under the GNU Affero
// General Public License v3.0 or later; see LICENSE.md. A commercial
// license (without AGPL source-disclosure terms) is available -
// contact legal@dankest.llc.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Mocha } = require('mocha');
const { listCoverageTests, selectShard } = require('../../bin/coverage-shard');

const GUARDED_KEYS = ['INDEXER_COIN', 'INDEXER_NETWORK'];
const LOAD_TIME_COIN_DEFAULT =
    /\bprocess\.env\.INDEXER_COIN\s*=\s*process\.env\.INDEXER_COIN\s*\|\|\s*['"]DOGE['"]/;

function snapshot(){
    return Object.fromEntries(GUARDED_KEYS.map(key => [key, process.env[key]]));
}

function restore(values){
    for(const key of GUARDED_KEYS){
        if(values[key] === undefined) delete process.env[key];
        else process.env[key] = values[key];
    }
}

function changedKeys(before, after){
    return GUARDED_KEYS.filter(key => before[key] !== after[key]);
}

function hasLoadTimeCoinDefault(file, repoRoot){
    const source = fs.readFileSync(path.resolve(repoRoot, file), 'utf8');
    return LOAD_TIME_COIN_DEFAULT.test(source);
}

async function inspectFiles(files, repoRoot){
    const original = snapshot();
    const leaks = [];
    const loadErrors = [];
    const loadTimeDefaults = [];
    restore({ INDEXER_COIN: 'BTC', INDEXER_NETWORK: 'regtest' });
    try{
        const mocha = new Mocha({ timeout: 30000 });
        for(const file of files){
            const before = snapshot();
            if(hasLoadTimeCoinDefault(file, repoRoot)) loadTimeDefaults.push(file);
            try{
                mocha.files = [path.resolve(repoRoot, file)];
                await mocha.loadFilesAsync();
            } catch(error){
                loadErrors.push({ file, message: error.message });
            } finally{
                const changed = changedKeys(before, snapshot());
                if(changed.length) leaks.push({ file, keys: changed });
                restore(before);
            }
        }
    } finally{
        restore(original);
    }
    return { leaks, loadErrors, loadTimeDefaults };
}

function filesFromArguments(args, repoRoot){
    if(args[0] === '--file' && args[1]) return [args[1]];
    const shard = Number(args[0]);
    const total = Number(args[1]);
    return selectShard(listCoverageTests(repoRoot), shard, total);
}

async function main(){
    const repoRoot = path.join(__dirname, '..', '..');
    const files = filesFromArguments(process.argv.slice(2), repoRoot);
    const result = await inspectFiles(files, repoRoot);
    for(const file of result.loadTimeDefaults){
        console.error(`${file}: load-time INDEXER_COIN default`);
    }
    for(const leak of result.leaks){
        console.error(`${leak.file}: changed ${leak.keys.join(', ')} while loading`);
    }
    for(const failure of result.loadErrors){
        console.error(`${failure.file}: failed to load: ${failure.message}`);
    }
    if(result.loadTimeDefaults.length || result.leaks.length || result.loadErrors.length){
        process.exitCode = 1;
    }
}

module.exports = {
    GUARDED_KEYS,
    changedKeys,
    hasLoadTimeCoinDefault,
    inspectFiles,
    restore,
    snapshot,
};

if(require.main === module) main();
