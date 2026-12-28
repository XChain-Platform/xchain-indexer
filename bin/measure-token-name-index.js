#!/usr/bin/env node
'use strict';

// MariaDB benchmark and answer-equivalence check for the indexed token-name lookup.
// Run against a disposable server only. The named database and benchmark table are
// replaced. No application database is read.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const mariadb = require('mariadb');
const sqlText = require('../src/db/database/sql_text.js');

const ROOT = path.join(__dirname, '..');
const MIGRATION = path.join(ROOT, 'src/sql/migrations/2026-12-26-index-tickers-lower-index.sql');
const TABLE = 'index_tickers';
const DEFAULT_SIZES = [60000, 3000000];
const INSERT_BATCH = 5000;

function options(argv){
    const out = {
        host: '127.0.0.1', port: 3306, user: 'root', database: 'ctnames1226',
        sizes: DEFAULT_SIZES,
    };
    for(const arg of argv){
        const split = arg.indexOf('=');
        if(!arg.startsWith('--') || split < 3) throw new Error('expected --name=value, got ' + arg);
        const key = arg.slice(2, split);
        const value = arg.slice(split + 1);
        if(key === 'port') out.port = Number(value);
        else if(key === 'sizes') out.sizes = value.split(',').map(Number);
        else if(Object.hasOwn(out, key)) out[key] = value;
        else throw new Error('unknown option --' + key);
    }
    if(!/^[A-Za-z0-9_]+$/.test(out.database)) throw new Error('database must be an identifier');
    if(!Number.isInteger(out.port) || out.port < 1 || out.port > 65535) throw new Error('invalid port');
    if(out.sizes.some(n => !Number.isInteger(n) || n < 1 || n > 3000000))
        throw new Error('sizes must be integers from 1 through 3000000');
    return out;
}

function csvNames(file){
    const names = [];
    for(const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)){
        const match = /^"((?:""|[^"])*)",/.exec(line);
        if(match) names.push(match[1].replace(/""/g, '"'));
    }
    return names;
}

function realNames(){
    const lists = ['BTC-ledger.csv', 'DOGE-ledger.csv'].map(file =>
        csvNames(path.join(ROOT, 'data/genesis', file)));
    const names = [];
    const longest = Math.max(...lists.map(list => list.length));
    for(let i = 0; i < longest; i++)
        for(const list of lists)
            if(i < list.length) names.push(list[i]);
    return names;
}

function evenly(values, count){
    if(count >= values.length) return values.slice();
    return Array.from({ length: count }, (_, i) => values[Math.floor(i * values.length / count)]);
}

function rng(seed){
    let state = seed >>> 0;
    return function(){
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return (state >>> 0) / 0x100000000;
    };
}

function randomSuffix(random, length){
    const alphabet = Array.from('aAzZ09 .:_-!%+[]{}()ÄäÖöÜüßİıΣσςЖж漢字💩');
    let value = '';
    for(let i = 0; i < length; i++) value += alphabet[Math.floor(random() * alphabet.length)];
    return value;
}

async function insertRows(conn, values, ignore){
    for(let offset = 0; offset < values.length; offset += INSERT_BATCH){
        const chunk = values.slice(offset, offset + INSERT_BATCH);
        const marks = chunk.map(() => '(?)').join(',');
        await conn.query('INSERT ' + (ignore ? 'IGNORE ' : '') + 'INTO ' + TABLE +
            ' (tick) VALUES ' + marks, chunk);
    }
}

async function makeBaseTable(conn){
    await conn.query('DROP TABLE IF EXISTS ' + TABLE);
    await conn.query('CREATE TABLE ' + TABLE + ' (' +
        'id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,' +
        'tick TEXT NOT NULL,' +
        'block_index BIGINT NULL' +
        ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin');
    await conn.query('CREATE UNIQUE INDEX tick ON ' + TABLE + ' (tick(250))');
    await conn.query('CREATE INDEX block_index ON ' + TABLE + ' (block_index)');
}

async function fill(conn, size, names){
    const curated = [
        'TOKEN', 'token', 'Token', ' token', 'token ', 'two  spaces',
        'PARENT.Child', 'parent.child', 'punct.!%_[]{}()', 'Ärger', 'ärGER',
        'İstanbul', 'istanbul', 'Σίσυφος', 'Жетон', '漢字', 'emoji💩name',
        'A'.repeat(250), 'A'.repeat(249) + ' ', 'under_score%bang!',
    ];
    const realCount = Math.min(names.length, Math.max(0, Math.floor(size / 2) - curated.length));
    await insertRows(conn, [...curated, ...evenly(names, realCount)], true);
    let [{ count }] = await conn.query('SELECT COUNT(*) AS count FROM ' + TABLE);
    count = Number(count);
    const random = rng(0x1226);
    let serial = 0;
    while(count < size){
        const take = Math.min(INSERT_BATCH, size - count);
        const rows = [];
        for(let i = 0; i < take; i++){
            rows.push('BENCH-' + String(serial).padStart(7, '0') + '-' +
                randomSuffix(random, 4 + (serial % 24)));
            serial++;
        }
        await insertRows(conn, rows, false);
        count += take;
    }
    return { curated, realCount, randomCount: size - realCount - curated.length };
}

async function lookup(conn, sql, name){
    const rows = await conn.query(sql, [String(name).toLowerCase()]);
    return rows.length ? String(rows[0].id) : null;
}

async function proveAnswers(conn, curated){
    const stored = await conn.query('SELECT tick FROM ' + TABLE + ' ORDER BY id');
    const sampled = evenly(stored.map(row => row.tick), 400);
    const candidates = [];
    for(const name of [...curated, ...sampled]){
        candidates.push(name, String(name).toLowerCase(), String(name).toUpperCase());
        candidates.push(String(name) + ' ');
    }
    for(let i = 0; i < 200; i++) candidates.push('ABSENT-' + i + '-ß Σ 💩');
    const oldSql = 'SELECT id FROM ' + TABLE + ' IGNORE INDEX (tick_lower) ' +
        'WHERE LOWER(tick)=? ORDER BY id ASC LIMIT 1';
    const newSql = 'SELECT id FROM ' + TABLE + ' WHERE tick_lower=? ORDER BY id ASC LIMIT 1';
    for(const name of candidates){
        const oldId = await lookup(conn, oldSql, name);
        const newId = await lookup(conn, newSql, name);
        assert.strictEqual(newId, oldId, 'lookup mismatch for ' + JSON.stringify(name));
    }
    const [{ mismatches }] = await conn.query(
        'SELECT COUNT(*) AS mismatches FROM ' + TABLE + ' WHERE BINARY tick_lower <> BINARY LOWER(tick)');
    assert.strictEqual(Number(mismatches), 0, 'generated values differ from LOWER(tick)');
    return candidates.length;
}

async function timeLookups(conn, sql, names, rounds){
    await lookup(conn, sql, names[0]);
    const started = performance.now();
    for(let i = 0; i < rounds; i++) await lookup(conn, sql, names[i % names.length]);
    return (performance.now() - started) / rounds;
}

async function measureSize(conn, size, names, migration){
    await makeBaseTable(conn);
    const mix = await fill(conn, size, names);
    const alterStarted = performance.now();
    for(const statement of sqlText.splitSqlStatements.call(sqlText, migration))
        await conn.query(statement);
    const alterMs = performance.now() - alterStarted;

    const queries = [
        'BENCH-' + String(Math.max(0, size - mix.realCount - mix.curated.length - 1)).padStart(7, '0'),
        'ABSENT-LOOKUP-ß-Σ-💩',
    ];
    const oldSql = 'SELECT id FROM ' + TABLE + ' IGNORE INDEX (tick_lower) ' +
        'WHERE LOWER(tick)=? ORDER BY id ASC LIMIT 1';
    const newSql = 'SELECT id FROM ' + TABLE + ' WHERE tick_lower=? ORDER BY id ASC LIMIT 1';
    const legacyMs = await timeLookups(conn, oldSql, queries, 20);
    const indexedMs = await timeLookups(conn, newSql, queries, 1000);
    const planRows = await conn.query('EXPLAIN FORMAT=JSON ' + newSql, [queries[1].toLowerCase()]);
    const plan = JSON.stringify(planRows);
    assert.match(plan, /tick_lower/, 'EXPLAIN does not name the generated-column index');
    const checked = size === 60000 ? await proveAnswers(conn, mix.curated) : 0;
    return {
        rows: size,
        alter_ms: Number(alterMs.toFixed(3)),
        legacy_lookup_ms: Number(legacyMs.toFixed(3)),
        indexed_lookup_ms: Number(indexedMs.toFixed(3)),
        equivalence_queries: checked,
        real_names: mix.realCount,
        random_names: mix.randomCount,
        indexed_plan: true,
    };
}

async function main(){
    const opts = options(process.argv.slice(2));
    const connection = await mariadb.createConnection({
        host: opts.host,
        port: opts.port,
        user: opts.user,
        password: process.env.CTNAMES_DB_PASSWORD,
        multipleStatements: false,
        bigIntAsNumber: false,
    });
    try {
        const version = await connection.query('SELECT VERSION() AS version');
        await connection.query('CREATE DATABASE IF NOT EXISTS `' + opts.database +
            '` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin');
        await connection.query('USE `' + opts.database + '`');
        const migration = fs.readFileSync(MIGRATION, 'utf8');
        const names = realNames();
        const results = [];
        for(const size of opts.sizes){
            const result = await measureSize(connection, size, names, migration);
            results.push(result);
            process.stdout.write(JSON.stringify(result) + '\n');
        }
        process.stdout.write(JSON.stringify({
            mariadb: version[0].version,
            answer: 'equivalent',
            genesis_names_available: names.length,
            results,
        }, null, 2) + '\n');
    } finally {
        await connection.end();
    }
}

main().catch(error => {
    process.stderr.write(error.stack + '\n');
    process.exitCode = 1;
});
