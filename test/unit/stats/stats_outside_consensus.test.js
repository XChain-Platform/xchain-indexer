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
 *********************************************************************/

'use strict';

process.env.INDEXER_COIN = 'BTC';
process.env.INDEXER_NETWORK = 'regtest';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const sinon = require('sinon');

const { getTestConfig } = require('../../fixtures/config');
const { listSrcTreeFiles } = require('../../helpers/src_tree_files');
const Utility = require('../../../src/utility');
const Database = require('../../../src/db');
const lifecycle = require('../../../src/hub/table_lifecycle.js');

const ROOT = path.join(__dirname, '../../..');
const SRC = path.join(ROOT, 'src');
const STATS_TABLES = [
    'stats_counts',
    'stats_members',
    'stats_token',
    'stats_address',
    'stats_dispenser',
    'stats_market'
];
const STATS_PATTERN = new RegExp(
    '(^|[^A-Za-z0-9_])(' + STATS_TABLES.join('|') + ')\\b',
    'gmi'
);

function statsTableNames(source){
    return [...String(source).matchAll(STATS_PATTERN)]
        .map((match) => match[2].toLowerCase());
}

function trackedSourceFiles(){
    return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'src'], {
        cwd: ROOT,
        encoding: 'utf8'
    }).split('\0').filter(Boolean).sort();
}

function stripComments(source, extension){
    let out = '';
    let quote = null;
    let block = false;
    let line = false;
    for(let i = 0; i < source.length; i++){
        const ch = source[i];
        const next = source[i + 1];
        if(block){
            if(ch === '*' && next === '/'){
                block = false;
                i++;
            }else if(ch === '\n') out += '\n';
            continue;
        }
        if(line){
            if(ch === '\n'){
                line = false;
                out += '\n';
            }
            continue;
        }
        if(quote){
            out += ch;
            if(ch === '\\' && next !== undefined){
                out += next;
                i++;
            }else if(ch === quote){
                quote = null;
            }
            continue;
        }
        if(ch === "'" || ch === '"' || ch === '`'){
            quote = ch;
            out += ch;
            continue;
        }
        if(ch === '/' && next === '*'){
            block = true;
            i++;
            continue;
        }
        if(ch === '/' && next === '/'){
            line = true;
            i++;
            continue;
        }
        if(extension === '.sql' && ch === '-' && next === '-'){
            line = true;
            i++;
            continue;
        }
        if(extension === '.sql' && ch === '#'){
            line = true;
            continue;
        }
        out += ch;
    }
    return out;
}

function codeOnly(source){
    const chars = [...String(source)];
    let quote = null;
    let block = false;
    let line = false;
    for(let i = 0; i < chars.length; i++){
        const ch = chars[i];
        const next = chars[i + 1];
        if(block){
            chars[i] = ch === '\n' ? '\n' : ' ';
            if(ch === '*' && next === '/'){
                chars[i + 1] = ' ';
                block = false;
                i++;
            }
            continue;
        }
        if(line){
            chars[i] = ch === '\n' ? '\n' : ' ';
            if(ch === '\n') line = false;
            continue;
        }
        if(quote){
            chars[i] = ch === '\n' ? '\n' : ' ';
            if(ch === '\\' && next !== undefined){
                chars[i + 1] = next === '\n' ? '\n' : ' ';
                i++;
            }else if(ch === quote){
                quote = null;
            }
            continue;
        }
        if(ch === '/' && next === '*'){
            chars[i] = ' ';
            chars[i + 1] = ' ';
            block = true;
            i++;
            continue;
        }
        if(ch === '/' && next === '/'){
            chars[i] = ' ';
            chars[i + 1] = ' ';
            line = true;
            i++;
            continue;
        }
        if(ch === "'" || ch === '"' || ch === '`'){
            chars[i] = ' ';
            quote = ch;
        }
    }
    return chars.join('');
}

function asyncMethodBody(source, methodName){
    const code = codeOnly(source);
    const method = new RegExp(`\\basync\\s+${methodName}\\s*\\(`).exec(code);
    if(!method) return null;

    const openParen = method.index + method[0].lastIndexOf('(');
    let parenDepth = 1;
    let closeParen = -1;
    for(let i = openParen + 1; i < code.length; i++){
        if(code[i] === '(') parenDepth++;
        else if(code[i] === ')' && --parenDepth === 0){
            closeParen = i;
            break;
        }
    }
    if(closeParen === -1) return null;

    const openBrace = code.indexOf('{', closeParen + 1);
    if(openBrace === -1) return null;
    let braceDepth = 1;
    for(let i = openBrace + 1; i < code.length; i++){
        if(code[i] === '{') braceDepth++;
        else if(code[i] === '}' && --braceDepth === 0){
            return code.slice(openBrace + 1, i);
        }
    }
    return null;
}

function finalizeBlockCallPositions(source){
    const body = asyncMethodBody(source, 'finalizeBlock');
    if(body === null) return null;
    return {
        createBlock: body.indexOf('createBlock('),
        roots: body.indexOf('computeAndStoreRoots('),
        stats: body.indexOf('refreshStatsForBlock(')
    };
}

function statsMatches(file){
    const source = stripComments(
        fs.readFileSync(path.join(ROOT, file), 'utf8'),
        path.extname(file)
    );
    const matches = [];
    for(const match of source.matchAll(STATS_PATTERN)){
        const nameOffset = match.index + match[1].length;
        const line = source.slice(0, nameOffset).split('\n').length;
        matches.push(`${file}:${line}:${match[2]}`);
    }
    return matches;
}

function makeDb(){
    const config = getTestConfig();
    const util = new Utility();
    sinon.stub(util, 'logError');
    const db = new Database(
        '127.0.0.1', 3306, 'xchain_btc_regtest', 'u', 'p', { config, util }
    );
    db.pool = {
        getConnection: sinon.stub().resolves({
            query: sinon.stub().resolves([]),
            release: sinon.stub().resolves()
        })
    };
    return db;
}

describe('stats tables stay outside consensus @regression @tier1', function(){
    afterEach(function(){ sinon.restore(); });

    it('keeps every stats table local, derived and outside every hash class', function(){
        const entries = lifecycle.TABLES.filter((entry) => entry.table.startsWith('stats_'));
        assert.deepStrictEqual(
            entries.map((entry) => entry.table).sort(),
            STATS_TABLES.slice().sort(),
            'src/hub/table_lifecycle.js rule: the complete stats table registry set must stay pinned'
        );
        for(const entry of entries){
            assert.ok(
                entry.replication === 'local' || entry.replication === 'follower-derived',
                `src/hub/table_lifecycle.js rule: ${entry.table} must never use a stream or snapshot replication class`
            );
            assert.deepStrictEqual(
                entry.hashed && entry.hashed.classes,
                [],
                `src/hub/table_lifecycle.js rule: ${entry.table} hashed.classes must stay empty`
            );
        }
        const classes = [...new Set(lifecycle.TABLES.flatMap((entry) =>
            entry.hashed && Array.isArray(entry.hashed.classes) ? entry.hashed.classes : []
        ))].sort();
        assert.ok(classes.length > 0,
            'src/hub/table_lifecycle.js rule: hash class coverage must not be vacuous');
        for(const hashClass of classes){
            const stats = lifecycle.hashClassTables(hashClass)
                .filter((table) => table.startsWith('stats_'));
            assert.deepStrictEqual(
                stats,
                [],
                `src/hub/table_lifecycle.js rule: hashClassTables('${hashClass}') must exclude every stats table`
            );
        }
    });

    it('allows stats table names only in the read model, DDL and lifecycle registry', function(){
        const files = trackedSourceFiles();
        assert.deepStrictEqual(
            statsTableNames('SELECT * FROM stats_counts JOIN stats_market'),
            ['stats_counts', 'stats_market'],
            'test/unit/stats/stats_outside_consensus.test.js rule: the source scanner must detect forbidden stats table references'
        );
        const helperJs = listSrcTreeFiles(SRC).map((file) => 'src/' + file).sort();
        const trackedJs = files.filter((file) => file.endsWith('.js'));
        assert.deepStrictEqual(
            helperJs,
            trackedJs,
            'test/helpers/src_tree_files.js rule: recursive source scan must cover every tracked JavaScript file under src/'
        );

        const allowed = (file) =>
            file.startsWith('src/stats/') ||
            /^src\/sql\/stats_[^/]+\.sql$/.test(file) ||
            file === 'src/sql/migrations/2026-12-05-stats-read-model-tables.sql' ||
            file === 'src/hub/table_lifecycle/block_and_special_tables.js';
        const misplaced = files.flatMap((file) =>
            statsMatches(file).filter(() => !allowed(file))
        );
        assert.deepStrictEqual(
            misplaced,
            [],
            'src/ rule: whole-word stats table names may appear only in stats code, stats DDL, the stats migration and the lifecycle registry'
        );

        const consensusReaders = [
            ['src/db/actions.js and src/db/actions/', (file) =>
                file === 'src/db/actions.js' || file.startsWith('src/db/actions/')],
            ['src/consensus/', (file) => file.startsWith('src/consensus/')],
            ['src/state_commitment/', (file) => file.startsWith('src/state_commitment/')],
            ['src/db/state_commitment/', (file) => file.startsWith('src/db/state_commitment/')],
            ['src/db/blocks/', (file) => file.startsWith('src/db/blocks/')],
            ['src/actions/', (file) => file.startsWith('src/actions/')],
            ['src/chain/', (file) => file.startsWith('src/chain/')],
            ['src/hub/hub_db_sync*', (file) =>
                file === 'src/hub/hub_db_sync.js' || file.startsWith('src/hub/hub_db_sync/')]
        ];
        for(const [label, includes] of consensusReaders){
            const readerFiles = files.filter(includes);
            assert.ok(
                readerFiles.length > 0,
                `${label} rule: the named consensus-reader scan must resolve at least one tracked file`
            );
            assert.deepStrictEqual(
                readerFiles.flatMap(statsMatches),
                [],
                `${label} rule: consensus, state-root and checkpoint readers must not name a stats table`
            );
        }
    });

    it('refreshes stats only after block hashes, state roots and rollback projections', function(){
        const blockPassesFile = 'src/XChainIndexer/block_passes.js';
        const source = fs.readFileSync(path.join(ROOT, blockPassesFile), 'utf8');
        const positions = finalizeBlockCallPositions(source);
        assert.ok(
            positions && positions.createBlock !== -1 && positions.stats > positions.createBlock,
            `${blockPassesFile} rule: finalizeBlock must refresh stats after createBlock`
        );
        assert.ok(
            positions.roots !== -1 && positions.stats > positions.roots,
            `${blockPassesFile} rule: finalizeBlock must refresh stats after computeAndStoreRoots`
        );

        const movedCalls = finalizeBlockCallPositions(`
            class Fixture {
                async finalizeBlock({ ignored = '}' }) {
                    // A closing brace here must not end the method: }
                    await this.unrelated();
                }
                async laterMethod() {
                    await this.createBlock();
                    await this.computeAndStoreRoots();
                    await this.refreshStatsForBlock();
                }
            }
        `);
        assert.deepStrictEqual(
            movedCalls,
            { createBlock: -1, roots: -1, stats: -1 },
            'test/unit/stats/stats_outside_consensus.test.js rule: calls after finalizeBlock must not satisfy its ordering check'
        );

        const rollbackFile = 'src/rollback/index.js';
        const rollbackSource = stripComments(
            fs.readFileSync(path.join(ROOT, rollbackFile), 'utf8'),
            '.js'
        );
        const rollbackWrites = asyncMethodBody(rollbackSource, 'applyRollbackWrites');
        const projections = rollbackWrites && rollbackWrites.indexOf('refreshDerivedProjections');
        const applyStats = rollbackWrites && rollbackWrites.indexOf('applyStatsAfterRollback');
        const retractions = rollbackWrites && rollbackWrites.indexOf('stageHubRetractions');
        assert.ok(
            rollbackWrites !== null && projections !== -1 && applyStats > projections && retractions > applyStats,
            `${rollbackFile} rule: rollback stats must run after projections and before hub retractions`
        );
    });

    it('executes block-hash and checkpoint readers without issuing stats SQL', async function(){
        const db = makeDb();
        const statements = [];
        sinon.stub(db, 'doQuery').callsFake(async (sql) => {
            statements.push(String(sql));
            return [];
        });
        sinon.stub(db, 'doQueryStrict').callsFake(async (sql) => {
            statements.push(String(sql));
            return [];
        });

        await db.getBlockHashes(5);
        const blockHashStats = statements.flatMap((sql, index) => {
            const hits = statsTableNames(sql);
            return hits.map((table) => `statement ${index + 1}:${table}`);
        });
        assert.deepStrictEqual(
            blockHashStats,
            [],
            'src/db/actions.js rule: getBlockHashes(5) must issue no SQL naming a stats table'
        );

        statements.length = 0;
        await db.getStoredBlockHashes(5);
        const checkpointStats = statements.flatMap((sql, index) => {
            const hits = statsTableNames(sql);
            return hits.map((table) => `statement ${index + 1}:${table}`);
        });
        assert.deepStrictEqual(
            checkpointStats,
            [],
            'src/db/blocks/ rule: getStoredBlockHashes(5) must issue no SQL naming a stats table for the hub-signed checkpoint'
        );
    });
});
